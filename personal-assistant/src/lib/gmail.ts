import { google, type gmail_v1 } from "googleapis";
import type { EmailThread, EmailMessage, SendEmailParams } from "@/types";

function getGmailClient(accessToken: string) {
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: accessToken });
  return google.gmail({ version: "v1", auth });
}

function header(headers: gmail_v1.Schema$MessagePartHeader[] | undefined, name: string) {
  return headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
}

export async function listEmailThreads(
  accessToken: string,
  options: { maxResults?: number; query?: string } = {}
): Promise<EmailThread[]> {
  const gmail = getGmailClient(accessToken);
  const { maxResults = 20, query = "" } = options;

  const listRes = await gmail.users.threads.list({
    userId: "me",
    maxResults: Math.min(Math.max(maxResults, 1), 50),
    q: query || "in:inbox",
  });

  const threads = listRes.data.threads ?? [];

  return Promise.all(
    threads.map(async (t) => {
      const res = await gmail.users.threads.get({
        userId: "me",
        id: t.id!,
        format: "metadata",
        metadataHeaders: ["Subject", "From", "Date"],
      });
      const messages = res.data.messages ?? [];
      const first = messages[0];
      const last = messages[messages.length - 1];
      return {
        id: t.id!,
        subject: header(first?.payload?.headers, "Subject") || "(no subject)",
        snippet: last?.snippet ?? "",
        from: header(last?.payload?.headers, "From"),
        date: header(last?.payload?.headers, "Date"),
        unread: messages.some((m) => m.labelIds?.includes("UNREAD")),
        messageCount: messages.length,
      } satisfies EmailThread;
    })
  );
}

function decode(data: string): string {
  return Buffer.from(data, "base64url").toString("utf-8");
}

function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Plain-text body of a message: text/plain if present, otherwise stripped HTML. */
function extractText(payload: gmail_v1.Schema$MessagePart | undefined): string {
  let plain = "";
  let html = "";
  const walk = (part: gmail_v1.Schema$MessagePart | undefined) => {
    if (!part) return;
    if (part.body?.data && !part.filename) {
      if (part.mimeType === "text/plain" && !plain) plain = decode(part.body.data);
      if (part.mimeType === "text/html" && !html) html = decode(part.body.data);
    }
    part.parts?.forEach(walk);
  };
  walk(payload);
  return plain.trim() || htmlToText(html);
}

/** Every message in a thread, with full plain-text bodies, oldest first. */
export async function getEmailThread(
  accessToken: string,
  threadId: string
): Promise<EmailMessage[]> {
  const gmail = getGmailClient(accessToken);
  const res = await gmail.users.threads.get({ userId: "me", id: threadId, format: "full" });

  return (res.data.messages ?? []).map((msg) => {
    const h = msg.payload?.headers;
    return {
      id: msg.id!,
      threadId: msg.threadId!,
      subject: header(h, "Subject"),
      from: header(h, "From"),
      to: header(h, "To"),
      date: header(h, "Date"),
      body: extractText(msg.payload),
      messageIdHeader: header(h, "Message-ID"),
    };
  });
}

/** Header values must never contain line breaks (header injection). */
function clean(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function encodeSubject(subject: string): string {
  const s = clean(subject);
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`;
}

export async function sendEmail(
  accessToken: string,
  params: SendEmailParams
): Promise<string> {
  const gmail = getGmailClient(accessToken);

  const headers = [
    `To: ${clean(params.to)}`,
    `Subject: ${encodeSubject(params.subject)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
  ];

  // Replies: Gmail threads on threadId plus the RFC Message-ID of the message
  // being answered, which is looked up from the thread itself.
  if (params.threadId) {
    const thread = await getEmailThread(accessToken, params.threadId);
    const last = thread[thread.length - 1];
    if (last?.messageIdHeader) {
      headers.push(`In-Reply-To: ${last.messageIdHeader}`, `References: ${last.messageIdHeader}`);
    }
  }

  const mime = [...headers, "", Buffer.from(params.body, "utf-8").toString("base64")].join("\r\n");

  const res = await gmail.users.messages.send({
    userId: "me",
    requestBody: {
      raw: Buffer.from(mime).toString("base64url"),
      threadId: params.threadId,
    },
  });

  return res.data.id!;
}
