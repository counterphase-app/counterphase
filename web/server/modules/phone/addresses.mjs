/** This computer's private addresses that a phone could reach. A public address is never offered or accepted. */
import { BlockList, isIPv4 } from 'node:net';
import os from 'node:os';

export const LOOPBACK = '127.0.0.1';

const LOCAL = new BlockList();
LOCAL.addSubnet('10.0.0.0', 8);
LOCAL.addSubnet('172.16.0.0', 12);
LOCAL.addSubnet('192.168.0.0', 16);
const TAILSCALE = new BlockList();
TAILSCALE.addSubnet('100.64.0.0', 10);
/** Some mobile networks use the same range, so the interface must be Tailscale's too. */
const TAILSCALE_INTERFACE = /^(tailscale|utun)/i;
/** Made by virtual machines, containers and VPNs. A phone on the Wi-Fi cannot reach them. */
const VIRTUAL_INTERFACE = /^(utun|tun|tap|wg|ppp|ipsec|bridge|vmnet|vmenet|docker|br-|veth|virbr|lxc|zt|vEthernet|VirtualBox|VMware)/i;

/**
 * Tailscale first, because it also works away from home.
 * @returns {{ host: string, kind: 'tailscale' | 'local', label: string }[]}
 */
export function privateAddresses(interfaces = os.networkInterfaces()) {
  const found = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const { address, family, internal } of list || []) {
      if (internal || family !== 'IPv4' || !isIPv4(address)) continue;
      if (TAILSCALE.check(address) && TAILSCALE_INTERFACE.test(name)) found.push({ host: address, kind: 'tailscale', label: 'Tailscale' });
      else if (LOCAL.check(address) && !VIRTUAL_INTERFACE.test(name)) found.push({ host: address, kind: 'local', label: 'This network only' });
    }
  }
  return found.sort((a, b) => Number(b.kind === 'tailscale') - Number(a.kind === 'tailscale'));
}
