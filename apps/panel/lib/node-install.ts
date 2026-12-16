/** Shell-quote a value only when it needs it, so the command stays readable. */
const q = (s: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/**
 * The command for a machine that should only run the daemon. The installer is served by the panel itself, and the
 * token lets it download the matching daemon from there. `address` is what the panel uses to reach that machine; empty
 * means "let the installer use its primary IP".
 */
export function nodeInstallCommand(origin: string, token: string, address: string): string {
  const base = origin.replace(/\/+$/, '');
  const a = address.trim();
  return `curl -fsSL ${q(`${base}/api/v1/nodes/enroll/install-node.sh`)} -o install-node.sh && sudo bash install-node.sh --panel ${q(base)} --token ${q(token)}${a ? ` --address ${q(a)}` : ''}`;
}

/** The command for a machine that already has the daemon installed (the manual route). */
export function nodeEnrolCommand(origin: string, token: string, address: string): string {
  return `enderite-daemon enroll -panel ${q(origin.replace(/\/+$/, ''))} -token ${q(token)} -address ${q(address.trim() || 'NODE_ADDRESS')}`;
}
