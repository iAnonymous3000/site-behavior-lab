import Link from "next/link";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { SiteChrome } from "../../_components/site-chrome";
import "@/app/_design/reading-imports";

export const dynamic = "force-static";

export const metadata = publicPageMetadata({
  title: "Plugin privacy policy",
  description: "What the Site Behavior Lab plugin receives, how it answers questions, who processes requests, how long data is kept and how to disconnect.",
  path: "/plugin/privacy/"
});

export default function PluginPrivacyPage() {
  return (
    <SiteChrome shellClassName="da">
      <div className="legal-page">
        <header className="legal-header">
          <p className="eyebrow">Site Behavior Lab</p>
          <h1>Plugin privacy policy</h1>
          <p>This policy covers the read-only plugin from{" "}
            <Link href="/about/#responsible" prefetch={false}>Site Behavior Lab</Link>.
            Use public domains or general topics only. Leave out personal details, private links, cookies,
            credentials, screenshots, logs and files.</p>
        </header>

        <section className="legal-section">
          <h2>What happens when you ask a question</h2>
          <p>Your AI provider can see your question, tool calls and answers. It may use details from the
            conversation or saved memories to choose what to send. Depending on the app, it may also send
            information such as your language, device type or approximate location. The plugin needs no
            Site Behavior Lab account.</p>
          <p>Our <Link href="/agents/#connector" prefetch={false}>public connector</Link> receives the tool name
            and inputs such as a domain, general topic words, a public record ID or a browser task.
            It uses those inputs to find published material in memory and sends results to the assistant.
            The connector keeps no search history. Its code does not save tool inputs or results to a
            database or write them to application logs.</p>
          <p>The connector cannot read your browser, open private cases, start a scan or change settings.
            It does not send your question to the website you ask about. If you follow a link, its host can
            see which resource you opened. A proposed test link can include the public topic you selected.</p>
        </section>

        <section className="legal-section">
          <h2>Hosting and retention</h2>
          <p>Cloudflare hosts the connector. It processes requests and the calling client’s network information,
            including its IP address, to route and protect the service. Our configuration turns off automatic
            request logs for this Worker. If the service fails, Cloudflare can still record error messages
            and where the code failed. It can keep those details in{" "}
            <a href="https://developers.cloudflare.com/workers/observability/logs/workers-logs/" rel="noreferrer">Workers Logs</a>{" "}
            for up to seven days. Other network and security records may have different retention periods
            under <a href="https://www.cloudflare.com/privacypolicy/" rel="noreferrer">Cloudflare’s privacy policy</a>.</p>
          <p>Your AI provider manages your chat history. In ChatGPT, regular chats generally stay in your
            account until you delete them. Workspace rules, temporary chats and exceptions can affect how
            long records remain. See the provider’s{" "}
            <a href="https://help.openai.com/en/articles/8983778-chat-and-file-retention-in-chatgpt" rel="noreferrer">retention and deletion rules</a>.</p>
        </section>

        <section className="legal-section">
          <h2>Your choices</h2>
          <p>Disconnect the plugin in your assistant’s settings to stop future calls through that connection.
            Manage previous chats and saved memories separately. See{" "}
            <a href="https://help.openai.com/en/articles/11487775-connected-apps-in-chatgpt" rel="noreferrer">ChatGPT app controls</a>.
            You can also <Link href="/investigate/" prefetch={false}>review evidence without an assistant</Link>.
            The separate website scanner has its own{" "}
            <Link href="/privacy/" prefetch={false}>data handling notice</Link>.</p>
          <p>Support requests are separate from tool calls. GitHub hosts the help form. If you post a question,
            your username and question will be public. Use a made-up example and leave out personal details.</p>
          <p>If you think personal data was exposed,{" "}
            <Link href="/security/" prefetch={false}>report it privately</Link>.
            Describe where it appeared without copying sensitive material.</p>
          <p><Link href="/plugin/support/" prefetch={false}>Plugin support</Link>{" · "}
            <Link href="/plugin/terms/" prefetch={false}>Terms of use</Link></p>
        </section>
      </div>
    </SiteChrome>
  );
}
