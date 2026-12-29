import Link from "next/link";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { SiteChrome } from "../../_components/site-chrome";
import "@/app/_design/reading-imports";

export const dynamic = "force-static";

export const metadata = publicPageMetadata({
  title: "Plugin terms of use",
  description: "Terms for using the Site Behavior Lab read-only plugin, including permitted inputs, limits of the evidence and how to stop using it.",
  path: "/plugin/terms/"
});

export default function PluginTermsPage() {
  return (
    <SiteChrome shellClassName="da">
      <div className="legal-page">
        <header className="legal-header">
          <p className="eyebrow">Site Behavior Lab</p>
          <h1>Plugin terms of use</h1>
          <p>These terms apply to the read-only plugin provided by{" "}
            <Link href="/about/#responsible" prefetch={false}>Site Behavior Lab</Link>.
            Your AI provider’s terms also apply when you use its assistant.</p>
        </header>

        <section className="legal-section">
          <h2>Use public information</h2>
          <p>Use the plugin to look up published evidence and get general browser guidance.
            Send only public domains, public record references or general topics. Do not share personal
            data, private links, credentials, cookies, files or logs. Do not try to access private
            records, bypass limits or interfere with the service.</p>
        </section>

        <section className="legal-section">
          <h2>Check the source before acting</h2>
          <p>Tests describe particular visits under recorded conditions. Websites change and an assistant
            can misread a result. Check the source and its limitations before relying on an answer.
            A test cannot establish legal compliance, guarantee privacy or determine what happened on your device.</p>
          <p>You choose whether to follow a suggestion. Review the possible loss of saved choices, sign-ins
            or other data before changing a browser setting or clearing data.</p>
        </section>

        <section className="legal-section">
          <h2>Separate services</h2>
          <p>The plugin cannot start a visit. A suggested test gives no permission to run it.
            Use the separate website scanner only on public sites you own or have permission to test.
            Respect refusals and challenges. External sources and services have their own terms.</p>
        </section>

        <section className="legal-section">
          <h2>Stop using the plugin or get help</h2>
          <p>You can stop at any time by disconnecting the plugin in your assistant.</p>
          <p><Link href="/plugin/privacy/" prefetch={false}>Privacy policy</Link>{" · "}
            <Link href="/plugin/support/" prefetch={false}>Plugin support</Link></p>
        </section>
      </div>
    </SiteChrome>
  );
}
