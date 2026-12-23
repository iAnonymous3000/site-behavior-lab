use adblock::lists::{FilterSet, ParseOptions};
use adblock::request::Request;
use adblock::resources::{MimeType, Resource, ResourceType};
use adblock::sourcemap::FilterRuleDebugInfo;
use adblock::url_parser::parse_url;
use adblock::Engine;
use wasm_bindgen::prelude::*;

const SOURCE_HEADER_PREFIX: &str = "! ===== source: ";
const SOURCE_HEADER_SUFFIX: &str = " =====";

// The engine resolves redirect-rule priority, aliases and exceptions. Its
// payload is only an internal identifier for an inert local response. Never
// forward script, URLs or arbitrary data from filter sources to a page.
const REDIRECTS: &[(&str, &[&str], &str)] = &[
    ("noop.js", &["noopjs"], "bm9vcC5qcw=="),
    ("noop.css", &[], "bm9vcC5jc3M="),
    ("noop.html", &["noopframe"], "bm9vcC5odG1s"),
    ("noop.txt", &["nooptext"], "bm9vcC50eHQ="),
    ("noop.json", &["noopjson"], "bm9vcC5qc29u"),
    ("empty", &[], "ZW1wdHk="),
    ("1x1.gif", &[], "MXgxLmdpZg=="),
    ("2x2.png", &[], "MngyLnBuZw=="),
    ("3x2.png", &[], "M3gyLnBuZw=="),
    ("32x32.png", &[], "MzJ4MzIucG5n"),
    ("noop-0.1s.mp3", &["noopmp3-0.1s"], "bm9vcC0wLjFzLm1wMw=="),
    ("noop-1s.mp4", &["noopmp4-1s"], "bm9vcC0xcy5tcDQ="),
    ("noop-vast2.xml", &["noopvast-2.0"], "bm9vcC12YXN0Mi54bWw="),
    ("noop-vast3.xml", &["noopvast-3.0"], "bm9vcC12YXN0My54bWw="),
    ("noop-vmap1.xml", &["noopvmap-1.0"], "bm9vcC12bWFwMS54bWw="),
];

fn with_resources(set: FilterSet) -> Engine {
    let mut engine = Engine::new_with_filter_set(set);
    engine.use_resources(REDIRECTS.iter().map(|&(name, aliases, token)| Resource {
        name: name.to_owned(),
        aliases: aliases.iter().map(|alias| alias.to_string()).collect(),
        kind: ResourceType::Mime(MimeType::TextPlain),
        content: token.to_owned(),
        dependencies: vec![],
        permission: Default::default(),
    }));
    engine
}

fn redirect_name(url: &str) -> Option<&'static str> {
    let body = url.strip_prefix("data:text/plain;base64,")?;
    REDIRECTS.iter().find(|row| row.2 == body).map(|row| row.0)
}

/// A compiled adblock engine, built once from newline-separated filter rules
/// (Brave / EasyList syntax) and then queried per network request.
#[wasm_bindgen]
pub struct AdblockEngine {
    inner: Engine,
    // The main engine returns one winning rule. A competing rule from
    // another list can hide a match eligible for Standard mode.
    first_party: Option<Engine>,
    source_urls: Vec<String>,
}

#[wasm_bindgen]
impl AdblockEngine {
    /// Build a compact engine from newline-separated filter list rules
    /// (debug metadata off; kept for low-memory / legacy boolean callers).
    #[wasm_bindgen(constructor)]
    pub fn new(rules: &str) -> AdblockEngine {
        let mut filter_set = FilterSet::new(false);
        let mut text = String::new();
        for line in rules.lines() {
            add_line(&mut text, line);
        }
        filter_set.add_filter_list(text, ParseOptions::default());
        AdblockEngine {
            inner: with_resources(filter_set),
            first_party: None,
            source_urls: Vec::new(),
        }
    }

    /// Build a full-telemetry engine with `FilterSet::new(true)` so every
    /// `checkDetailed` query reports the matched filter rule, originating list
    /// URL, line number, exception rule, `$redirect` surrogate, `$removeparam`
    /// rewritten URL, and Brave Standard vs. Aggressive blocking verdicts.
    #[wasm_bindgen(js_name = newWithDebug)]
    pub fn new_with_debug(rules: &str) -> AdblockEngine {
        let mut filter_set = FilterSet::new(true);
        let mut source_urls: Vec<String> = Vec::new();
        let mut first_party = FilterSet::new(true);
        let mut add_source = |url: String, chunk: String| {
            // Preserve source and line positions in both sets. Keep the
            // exceptions and cancellations which constrain a same-site rule.
            let mut subset = String::new();
            for line in chunk.lines() {
                if url.contains("brave-firstparty")
                    || line.starts_with("@@")
                    || line.contains("badfilter")
                    || rule_targets_first_party(line)
                {
                    subset.push_str(line);
                }
                subset.push('\n');
            }
            source_urls.push(url);
            filter_set.add_filter_list(chunk, ParseOptions::default());
            first_party.add_filter_list(subset, ParseOptions::default());
        };
        let mut current_source: Option<String> = None;
        let mut current_chunk = String::new();
        let mut saw_marker = false;

        for line in rules.lines() {
            if let Some(rest) = line.strip_prefix(SOURCE_HEADER_PREFIX) {
                let url = rest
                    .strip_suffix(SOURCE_HEADER_SUFFIX)
                    .unwrap_or(rest)
                    .trim();
                if saw_marker {
                    add_source(
                        current_source
                            .take()
                            .unwrap_or_else(|| "unknown".to_string()),
                        std::mem::take(&mut current_chunk),
                    );
                } else {
                    current_chunk.clear();
                }
                saw_marker = true;
                current_source = Some(url.to_string());
                continue;
            }
            add_line(&mut current_chunk, line);
        }

        add_source(
            current_source.unwrap_or_else(|| "custom".to_string()),
            current_chunk,
        );

        AdblockEngine {
            inner: with_resources(filter_set),
            first_party: Some(with_resources(first_party)),
            source_urls,
        }
    }

    /// Number of distinct source lists indexed when constructed with `newWithDebug`.
    #[wasm_bindgen(js_name = sourceCount)]
    pub fn source_count(&self) -> usize {
        self.source_urls.len()
    }

    /// Returns true if a request to `url` of `request_type`, initiated by
    /// `source_url`, would be blocked by the loaded lists. Kept for offline
    /// callers whose historical contract has GET semantics.
    pub fn check(&mut self, url: &str, source_url: &str, request_type: &str) -> bool {
        self.check_with_method(url, source_url, request_type, "GET")
    }

    /// Method-aware network match for live routed requests. adblock-rust 0.13
    /// added `$method=` filters, so the scanner must pass the browser's actual
    /// method rather than silently treating POST/HEAD as GET.
    #[wasm_bindgen(js_name = checkWithMethod)]
    pub fn check_with_method(
        &mut self,
        url: &str,
        source_url: &str,
        request_type: &str,
        method: &str,
    ) -> bool {
        match Request::new(url, source_url, request_type, method) {
            Ok(request) => {
                self.select_party(&request, source_url);
                self.inner.check_network_request(&request).should_block()
            }
            Err(_) => false,
        }
    }

    /// Full `BlockerResult` query returning JSON with rule/list attribution,
    /// exceptions, `$redirect` surrogate, `$removeparam` rewritten URL, and
    /// both Brave Standard and Aggressive verdicts.
    #[wasm_bindgen(js_name = checkDetailed)]
    pub fn check_detailed(
        &mut self,
        url: &str,
        source_url: &str,
        request_type: &str,
        method: &str,
    ) -> String {
        let request = match Request::new(url, source_url, request_type, method) {
            Ok(req) => req,
            Err(_) => {
                return "{\"shouldBlock\":false,\"shouldBlockStandard\":false,\"shouldBlockAggressive\":false,\"matched\":false,\"isThirdParty\":false,\"important\":false,\"filter\":null,\"filterList\":null,\"filterLine\":null,\"exception\":null,\"exceptionList\":null,\"redirect\":null,\"rewrittenUrl\":null}".to_string();
            }
        };

        self.select_party(&request, source_url);
        let result = self.inner.check_network_request(&request);
        let should_block_aggressive = result.should_block();
        let (raw, list, _) = self.extract_debug_info(&result.filter);
        let eligible = request.is_third_party
            || list.is_some_and(|name| name.contains("brave-firstparty"))
            || raw.is_some_and(rule_targets_first_party);
        // Never bypass a global exception. Only look for another eligible
        // winner if the all-lists decision blocks a same-site request.
        let overlap = if should_block_aggressive && !eligible {
            self.first_party
                .as_ref()
                .map(|engine| engine.check_network_request(&request))
                .filter(|hit| hit.should_block())
        } else {
            None
        };
        let should_block_standard = should_block_aggressive && (eligible || overlap.is_some());
        let selected = overlap.as_ref().unwrap_or(&result);
        let (filter_raw, filter_list, filter_line) = self.extract_debug_info(&selected.filter);
        let (exception_raw, exception_list, _) = self.extract_debug_info(&result.exception);

        let matched = result.filter.is_some()
            || result.exception.is_some()
            || result.redirect.is_some()
            || result.rewritten_url.is_some();

        let mut out = String::with_capacity(256);
        out.push_str("{\"shouldBlock\":");
        out.push_str(if should_block_aggressive {
            "true"
        } else {
            "false"
        });
        out.push_str(",\"shouldBlockStandard\":");
        out.push_str(if should_block_standard {
            "true"
        } else {
            "false"
        });
        out.push_str(",\"shouldBlockAggressive\":");
        out.push_str(if should_block_aggressive {
            "true"
        } else {
            "false"
        });
        out.push_str(",\"matched\":");
        out.push_str(if matched { "true" } else { "false" });
        out.push_str(",\"isThirdParty\":");
        out.push_str(if request.is_third_party {
            "true"
        } else {
            "false"
        });
        out.push_str(",\"important\":");
        out.push_str(if selected.important { "true" } else { "false" });
        out.push_str(",\"filter\":");
        push_json_opt_str(&mut out, filter_raw.map(original_rule).as_deref());
        out.push_str(",\"filterList\":");
        push_json_opt_str(&mut out, filter_list);
        out.push_str(",\"filterLine\":");
        match filter_line {
            Some(line) => out.push_str(&line.to_string()),
            None => out.push_str("null"),
        }
        out.push_str(",\"exception\":");
        push_json_opt_str(&mut out, exception_raw.map(original_rule).as_deref());
        out.push_str(",\"exceptionList\":");
        push_json_opt_str(&mut out, exception_list);
        out.push_str(",\"redirect\":");
        push_json_opt_str(&mut out, result.redirect.as_deref().and_then(redirect_name));
        out.push_str(",\"rewrittenUrl\":");
        push_json_opt_str(&mut out, result.rewritten_url.as_deref());
        out.push('}');
        out
    }

    // adblock-rust 0.13 understands tags and ordinary first/third-party
    // options. A strict party option compares exact hosts, even for siblings.
    // Revisit on upgrades. In 0.13 tags let a single ruleset account for
    // normal exceptions to a strict match and vice versa.
    #[allow(deprecated)]
    fn select_party(&mut self, request: &Request, source_url: &str) {
        let tag = parse_url(source_url).map(|source| {
            if request.hostname == source.hostname() {
                "sbl-strict1p"
            } else {
                "sbl-strict3p"
            }
        });
        for engine in std::iter::once(&mut self.inner).chain(self.first_party.iter_mut()) {
            match tag {
                Some(name) if !engine.tag_exists(name) => engine.use_tags(&[name]),
                None => engine.use_tags(&[]),
                _ => {}
            }
        }
    }

    fn extract_debug_info<'a>(
        &'a self,
        info: &'a Option<FilterRuleDebugInfo>,
    ) -> (Option<&'a str>, Option<&'a str>, Option<u32>) {
        let Some(info) = info else {
            return (None, None, None);
        };
        let raw = info.raw_line.as_deref();
        let (list, line) = match &info.source_location {
            Some(loc) => (
                self.source_urls
                    .get(loc.source_index as usize)
                    .map(|s| s.as_str()),
                Some(loc.line_number + 1),
            ),
            None => (None, None),
        };
        (raw, list, line)
    }
}

fn rule_options(raw_rule: &str) -> Option<&str> {
    let rule = raw_rule.strip_prefix("@@").unwrap_or(raw_rule);
    // A dollar in a regex pattern or in an option value is not a separator.
    if let Some(regex) = rule.strip_prefix('/') {
        for (i, _) in regex.match_indices("/$") {
            if regex[..i].bytes().rev().take_while(|&b| b == b'\\').count() % 2 == 0 {
                return Some(&regex[i + 2..]);
            }
        }
        if regex.ends_with('/') {
            return None;
        }
    }
    rule.split_once('$').map(|(_, options)| options)
}

fn rule_targets_first_party(raw_rule: &str) -> bool {
    rule_options(raw_rule).is_some_and(|options| {
        options.split(',').any(|opt| {
            matches!(
                opt.trim(),
                "1p" | "first-party" | "~3p" | "~third-party" | "strict1p" | "tag=sbl-strict1p"
            )
        })
    })
}

fn add_line(chunk: &mut String, line: &str) {
    // Preserve blank lines even at the start of a source list.
    if line.contains("tag=sbl-strict") {
        chunk.push('\n');
        return;
    }
    let options = rule_options(line).filter(|options| {
        options.contains("strict")
            && !line.starts_with('!')
            && options.split(',').all(|o| {
                !o.contains('=')
                    || o.starts_with("domain=")
                    || o.starts_with("method=")
                    || o.starts_with("to=")
                    || o.starts_with("from=")
            })
    });
    if let Some(opts) = options {
        chunk.push_str(&line[..line.len() - opts.len()]);
        for (i, option) in opts.split(',').enumerate() {
            if i > 0 {
                chunk.push(',');
            }
            chunk.push_str(match option {
                "strict1p" => "tag=sbl-strict1p",
                "strict3p" => "tag=sbl-strict3p",
                other => other,
            });
        }
    } else {
        chunk.push_str(line);
    }
    chunk.push('\n');
}

fn original_rule(rule: &str) -> std::borrow::Cow<'_, str> {
    if rule.contains("tag=sbl-strict") {
        rule.replace("tag=sbl-strict", "strict").into()
    } else {
        rule.into()
    }
}

fn push_json_opt_str(out: &mut String, value: Option<&str>) {
    match value {
        Some(s) => push_json_str(out, s),
        None => out.push_str("null"),
    }
}

fn push_json_str(out: &mut String, value: &str) {
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                use std::fmt::Write;
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn regex_blocks_and_exceptions_apply_in_the_same_engine() {
        let mut engine = AdblockEngine::new_with_debug(
            "/ads[0-9]+[.]js/$script\n@@/allow-ads[0-9]+[.]js/$script",
        );
        let src = "https://shop.example/";
        assert!(engine.check("https://assets.test/ads42.js", src, "script"));
        assert!(!engine.check("https://assets.test/allow-ads42.js", src, "script"));
        assert!(!engine.check("https://assets.test/ads.js", src, "script"));
    }

    #[test]
    fn standard_considers_overlaps_without_ignoring_exceptions() {
        let first = "! ===== source: https://test/brave-firstparty.txt =====\n";
        let other = "! ===== source: https://test/easyprivacy.txt =====\n";
        let shared = "||shop.example/a.js$script\n";
        let url = "https://shop.example/a.js";
        for rule in [
            shared,
            "||shop.example^$script\n",
            "||shop.example/a$script\n",
        ] {
            for rules in [
                format!("{other}{shared}{first}\n{rule}"),
                format!("{first}\n{rule}{other}{shared}"),
            ] {
                let standard = |rules: &str| {
                    AdblockEngine::new_with_debug(rules).check_detailed(url, url, "script", "GET")
                };
                let result = standard(&rules);
                assert!(result.contains("\"shouldBlockStandard\":true"), "{result}");
                assert!(result.contains("brave-firstparty.txt"), "{result}");
                assert!(result.contains("\"filterLine\":2"), "{result}");
                let except = standard(&format!("{rules}@@{shared}"));
                assert!(except.contains("\"shouldBlockStandard\":false"), "{except}");
            }
        }
        let ordinary = format!("{other}{shared}");
        let check = |rules: &str| {
            AdblockEngine::new_with_debug(rules)
                .check_detailed(url, url, "script", "GET")
                .contains("\"shouldBlockStandard\":true")
        };
        assert!(!check(&ordinary));
        assert!(check(&format!("{ordinary}||shop.example^$script,1p")));
        assert!(!check(&format!("{ordinary}{first}||shop.example^$image")));
    }

    #[test]
    fn operands_are_not_rule_options() {
        assert!(rule_targets_first_party("/banner$/$script,1p"));
        assert!(rule_targets_first_party(
            "@@||example.test^$1p,removeparam=/^x$/"
        ));
        assert!(rule_targets_first_party("||example.test^$script,strict1p"));
        assert!(!rule_targets_first_party("/a$1p,b/"));
        assert!(!rule_targets_first_party("/a$/$script,strict3p"));
        assert!(!rule_targets_first_party(r"/a\/$1p,b/"));
    }

    #[test]
    fn strict_party_respects_exceptions_and_reserved_tags() {
        let mut engine = AdblockEngine::new_with_debug(
            "||shop.example/a$script,strict1p\n@@||shop.example/a$script\n||shop.example/b$script\n@@||shop.example/b$script,strict1p,method=get\n||shop.example/c$tag=sbl-strict1p",
        );
        let src = "https://shop.example/";
        let cdn = "https://cdn.shop.example/";
        assert!(!engine.check("https://shop.example/a", src, "script"));
        assert!(!engine.check("https://shop.example/b", src, "script"));
        assert!(engine.check("https://shop.example/b", cdn, "script"));
        assert!(!engine.check("https://shop.example/c", src, "script"));
        for (name, _, token) in REDIRECTS {
            assert_eq!(
                redirect_name(&format!("data:text/plain;base64,{token}")),
                Some(*name)
            );
        }
    }

    #[test]
    fn strict_party_follows_the_current_source_and_preserves_the_rule() {
        let mut engine = AdblockEngine::new_with_debug("! ===== source: example =====\n\n\n||shop.example^$script,strict1p\n||cdn.shop.example^$image,strict3p");
        let src = "https://shop.example/";
        let cdn = "https://cdn.shop.example/";
        let result = engine.check_detailed(src, src, "script", "GET");
        assert!(
            result.contains(r#""shouldBlockStandard":true"#),
            "{}",
            result
        );
        assert!(result.contains(r#""filterLine":3"#), "{}", result);
        assert!(result.contains("$script,strict1p"));
        assert!(!engine.check(cdn, src, "script"));
        assert!(engine.check(cdn, src, "image"));
        assert!(!engine.check(cdn, cdn, "image"));
        assert!(engine.check(cdn, cdn, "script"));
    }

    #[test]
    fn supported_redirects_return_labels_and_a_redirect_rule_alone_does_not_block() {
        let mut engine = AdblockEngine::new_with_debug(
            "||ad.example^$script,redirect=noopjs\n||ad.example^$image,redirect-rule=1x1.gif",
        );
        for (resource, name, blocked) in [("script", "noop.js", true), ("image", "1x1.gif", false)]
        {
            let result = engine.check_detailed(
                "https://ad.example/a",
                "https://shop.example/",
                resource,
                "GET",
            );
            assert!(
                result.contains(&format!(r#""redirect":"{name}""#)),
                "{}",
                result
            );
            assert!(result.contains(&format!(r#""shouldBlockAggressive":{blocked}"#)));
        }
    }
}
