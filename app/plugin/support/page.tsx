import Link from "next/link";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { SiteChrome } from "../../_components/site-chrome";
import "@/app/_design/reading-imports";

export const dynamic = "force-static";

export const metadata = publicPageMetadata({
  title: "Plugin support",
  description: "Find a missing source, check a privacy answer or get help with the Site Behavior Lab plugin without sharing your browsing data.",
  path: "/plugin/support/"
});

const HELP_URL = "https://github.com/iAnonymous3000/site-behavior-lab/issues/new?template=plugin-help.yml";

export default function PluginSupportPage() {
  return (
    <SiteChrome shellClassName="da">
      <div className="legal-page">
        <header className="legal-header">
          <p className="eyebrow">Site Behavior Lab</p>
          <h1>Plugin support</h1>
          <p>Ask about a public website or a general browser task. The plugin looks up past tests and
            offers steps you can take yourself. It cannot see your screen, visit a site or change your browser.</p>
        </header>

        <section className="legal-section">
          <h2>I can’t find a test</h2>
          <p>Try a public domain and a specific action, such as rejecting cookies on BBC.com. Leave off the
            rest of the address. If the assistant can’t find a match, check the{" "}
            <Link href="/investigate/actions/" prefetch={false}>list of tested actions</Link>.
            A visit to a homepage cannot answer what happens when you type, sign in or play a video.</p>
          <p>A suggested test plan is a draft for you to review. The plugin does not submit it to anyone,
            save it or run a test.</p>
        </section>

        <section className="legal-section">
          <h2>The answer looks wrong</h2>
          <p>Ask for the source, date and exact step. Compare them with the linked record. A missing
            test leaves the question open. A response to a request cannot tell you what a company kept.</p>
          <p>If the published record itself needs a correction, use the{" "}
            <Link href="/corrections/" prefetch={false}>corrections process</Link>.</p>
        </section>

        <section className="legal-section">
          <h2>The plugin won’t connect</h2>
          <p>Check that Site Behavior Lab is available in your assistant and selected in the conversation.
            Try a new chat with a general question. No Site Behavior Lab account or password is required.
            You can also use the <Link href="/investigate/privacy-steps/" prefetch={false}>browser guides</Link>{" "}
            without connecting an assistant.</p>
        </section>

        <section className="legal-section">
          <h2>Get help from the project</h2>
          <p>Both private reports and public questions require a GitHub account.</p>
          <p><strong>Possible privacy or security issue?</strong> Use the{" "}
            <Link href="/security/" prefetch={false}>private reporting channel</Link>.
            Tell us where the issue appears without copying any sensitive material.</p>
          <p>For general help, use the public issue form.{" "}
            <strong>Your username and question will be public.</strong> Use a made-up example.
            Leave out private links, chat transcripts, screenshots, logs, cookies and personal details.</p>
          <p><a href={HELP_URL} rel="noreferrer">Ask for help on GitHub</a></p>
          <p><Link href="/plugin/privacy/" prefetch={false}>Privacy policy</Link>{" · "}
            <Link href="/plugin/terms/" prefetch={false}>Terms of use</Link></p>
        </section>
      </div>
    </SiteChrome>
  );
}
