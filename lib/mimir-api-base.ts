// The one rule for the Mimir API base URL that every stack hands its Lambdas
// and AgentCore runtimes (env MIMIR_API_BASE) and the integration registration
// (MimirBaseUrl). scripts/derive-mimir-auth.js applies the same rule at deploy
// time, so the token issuer and the API calls always come from the same host.
//
// - MIMIR_API_BASE in the synth environment wins (a Mimir host that is not
//   <instance>.mjoll.no). It must be https://<host>[:port].
// - Otherwise https://<MimirInstance>.mjoll.no, with MimirInstance 'us' when
//   blank, so existing us deployments keep the same URL.
// The instance becomes part of a hostname, so it may only hold lowercase
// letters, digits and inner hyphens: a value such as 'x@other.example/' must
// not turn into a request to another host.

const INSTANCE_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const BASE_RE = /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?$/;

export function mimirApiBase(instance?: unknown, override?: string): string {
  if (override && override.trim()) {
    const base = override.trim().replace(/\/+$/, '');
    if (!BASE_RE.test(base)) {
      throw new Error(`MIMIR_API_BASE must be https://<host>, got ${JSON.stringify(override)}`);
    }
    return base;
  }
  const name = String(instance ?? '').trim().toLowerCase() || 'us';
  if (!INSTANCE_RE.test(name)) {
    throw new Error(`MimirInstance must be lowercase letters, digits and hyphens (e.g. us), got ${JSON.stringify(instance)}`);
  }
  return `https://${name}.mjoll.no`;
}
