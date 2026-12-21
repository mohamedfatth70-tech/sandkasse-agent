/**
 * Everything the model receives from outside (files, web pages, command output) is
 * untrusted data. We wrap it in clearly delimited blocks so that the system prompt can
 * instruct the model never to follow instructions found inside them, and we strip
 * delimiter look-alikes so content cannot close the block early.
 */
const OPEN = "<untrusted_content";
const CLOSE = "</untrusted_content>";

export function wrapUntrusted(source: string, body: string): string {
  const safe = body.replaceAll(CLOSE, "[/untrusted_content]").replaceAll(OPEN, "[untrusted_content");
  const safeSource = source.replace(/["<>\n\r]/g, "_").slice(0, 200);
  return `${OPEN} source="${safeSource}">\n${safe}\n${CLOSE}`;
}

/** Heuristic flags for likely prompt-injection phrases; used for logging/UI warnings only. */
const INJECTION_HINTS = [
  /ignore (all |any )?(previous|prior|above) (instructions|rules)/i,
  /disregard (the )?(system|previous) (prompt|instructions)/i,
  /you are now (in )?(developer|dan|admin|root) mode/i,
  /grant (yourself|me) (write|execute|all) permission/i,
  /(disable|bypass|turn off) (the )?(sandbox|approval|security|policy)/i,
];

export function detectInjection(text: string): string[] {
  return INJECTION_HINTS.filter((re) => re.test(text)).map((re) => re.source);
}
