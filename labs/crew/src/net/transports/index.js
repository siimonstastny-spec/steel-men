// STEEL MEN: Crew - network transport factory (block C7). Adapted from STEEL MEN (RTS) src/net/transports/index.js:
// no claude.ai room transport (Crew is a standalone web game / lab), Crew channel interface (channelBase.js).
//   const t = await createTransport()          // or createTransport({ prefer: 'p2p' | 'broadcast' })
//   t.kind ('p2p' | 'broadcast' | 'loopback'), t.selfId, await t.join(roomName) -> channel, t.dispose()
// URL ?net=p2p forces WebRTC, ?net=broadcast the local two-tab transport. Without it: broadcast on localhost
// (dev / QA tests stay offline), else P2P, else broadcast.
import { NET } from '../../config/net.js';
import { BroadcastTransport } from './BroadcastTransport.js';
import { P2PTransport, P2PError, P2P_ERROR } from './P2PTransport.js';
import { LoopbackHub } from './LoopbackTransport.js';

export { BroadcastTransport, P2PTransport, P2PError, P2P_ERROR, LoopbackHub };

/** Transport chosen by the URL parameter (?net=p2p | broadcast) or null */
export function preferredTransport() {
  try {
    const v = new URLSearchParams(globalThis.location?.search ?? '').get(NET.urlParam);
    return v === 'p2p' || v === 'broadcast' ? v : null;
  } catch { return null; }
}

const isLocalDev = () => NET.localHosts.includes(globalThis.location?.hostname ?? '');
const broadcast = () => (BroadcastTransport.available() ? new BroadcastTransport() : null);

/**
 * @param {{ prefer?: 'p2p' | 'broadcast' }} [opts]
 * @returns {Promise<P2PTransport | BroadcastTransport | null>}  null = no network play possible here
 */
export async function createTransport(opts = {}) {
  const prefer = opts.prefer ?? preferredTransport();
  if (prefer === 'broadcast') return broadcast();
  if (prefer === 'p2p') return P2PTransport.create();
  if (isLocalDev()) return broadcast();
  return (await P2PTransport.create()) ?? broadcast();
}
