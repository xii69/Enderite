import { connect } from 'net';

export interface ProbeResult { open: boolean; ms: number | null; error: string | null }

/** Tries a TCP connection from this machine. It shows that something accepts connections on the address from here, nothing about the internet. */
export function tcpProbe(host: string, port: number, timeoutMs = 3000): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const sock = connect({ host, port });
    let done = false;
    const finish = (r: ProbeResult) => { if (done) return; done = true; sock.destroy(); resolve(r); };
    sock.setTimeout(timeoutMs, () => finish({ open: false, ms: null, error: `no answer within ${Math.round(timeoutMs / 1000)} s (a firewall may be dropping the connection)` }));
    sock.once('connect', () => finish({ open: true, ms: Date.now() - started, error: null }));
    sock.once('error', (e: NodeJS.ErrnoException) => finish({ open: false, ms: null, error: e.code === 'ECONNREFUSED' ? 'connection refused (nothing listens on that port)' : e.message }));
  });
}
