import { bindingsOverlap } from '../servers/ports';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { AuditService } from '../audit/audit.service';
import { NodesService } from '../nodes/nodes.service';
import { PrismaService } from '../prisma/prisma.service';
import { mapDaemonError } from '../servers/files.service';
import { resolveBindIp, suggestForPort } from '../servers/ports';
import { PROTOCOL_LISTENING } from '../nodes/daemon.client';
import { ServersService } from '../servers/servers.service';
import type { AddPortDto, CreateNetworkDto, Scope, UpdatePortDto } from './networking.dto';

const STOPPED = ['OFFLINE', 'CRASHED', 'ERROR'];
const MAX_EXTRA_PORTS = 8;
const TX = { timeout: 120_000, maxWait: 15_000 };

type PortRow = { id: string; label: string | null; protocol: 'TCP' | 'UDP'; containerPort: number; hostPort: number | null; bindIp: string | null; scope: string; isPrimary: boolean };
const portDto = (p: PortRow, nodeAddr: string) => ({
  id: p.id, label: p.label, protocol: p.protocol, containerPort: p.containerPort, hostPort: p.hostPort, bindIp: p.bindIp, scope: p.scope, isPrimary: p.isPrimary,
  address: p.hostPort ? `${p.scope === 'HOST_LOCAL' ? 'localhost' : p.bindIp && p.bindIp !== '0.0.0.0' ? p.bindIp : nodeAddr}:${p.hostPort}` : null,
});

/** Validates an IPv4 CIDR the way an administrator would expect: real octets and a sane network address. */
export function validSubnet(cidr: string): boolean {
  const [ip = '', bits] = cidr.split('/');
  return isIPv4(ip) && Number(bits) >= 16 && Number(bits) <= 29;
}

@Injectable()
export class NetworkingService {
  constructor(private readonly prisma: PrismaService, private readonly nodes: NodesService, private readonly servers: ServersService, private readonly audit: AuditService) {}

  // ───────────── ports ─────────────
  async listPorts(serverId: string) {
    const s = await this.servers.getFull(serverId);
    return { ports: [...s.ports].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.containerPort - b.containerPort).map((p) => portDto(p, s.node.fqdn)), rangeStart: s.node.portRangeStart, rangeEnd: s.node.portRangeEnd };
  }

  /**
   * Ports the running server has open inside its container that are not declared yet. They cannot be reached from outside
   * until they are added (a restart is needed, ports are part of the container).
   */
  async detectedPorts(serverId: string) {
    const s = await this.servers.getFull(serverId);
    const running = s.state === 'RUNNING' || s.state === 'STARTING';
    if (!running) return { running: false, ports: [] as Array<{ protocol: 'TCP' | 'UDP'; containerPort: number; loopbackOnly: boolean; label: string; scope: Scope }> };
    await this.nodes.assertProtocol(s.node, PROTOCOL_LISTENING, 'Detecting open ports');
    const r = await this.nodes.client(s.node).request<{ ports: Array<{ protocol: 'tcp' | 'udp'; port: number; loopbackOnly: boolean }> }>('GET', `/v1/servers/${serverId}/listening`).catch((e) => { throw mapDaemonError(e); });
    const declared = new Set(s.ports.map((p) => `${p.protocol}/${p.containerPort}`));
    const ports = r.ports
      .map((l) => ({ protocol: l.protocol.toUpperCase() as 'TCP' | 'UDP', containerPort: l.port, loopbackOnly: l.loopbackOnly }))
      .filter((l) => !declared.has(`${l.protocol}/${l.containerPort}`))
      .map((l) => ({ ...l, ...suggestForPort(l.protocol, l.containerPort) }));
    return { running: true, ports };
  }

  /** Every allocation on a node, with its owner: the port manager overview. */
  /** `visible` here and below: the servers the caller may see (null: all). Others are not named. */
  async nodePorts(nodeId: string, visible: string[] | null) {
    const node = await this.prisma.node.findUnique({ where: { id: nodeId } });
    if (!node) throw new NotFoundException('Node not found');
    const rows = await this.prisma.portAllocation.findMany({ where: { nodeId }, include: { server: { select: { id: true, name: true, state: true } } }, orderBy: [{ hostPort: 'asc' }, { containerPort: 'asc' }] });
    return { rangeStart: node.portRangeStart, rangeEnd: node.portRangeEnd, ports: rows.map((r) => (!visible || !r.serverId || visible.includes(r.serverId) ? { ...portDto(r, node.fqdn), server: r.server } : { ...portDto(r, node.fqdn), label: null, server: null })) };
  }

  /** Is host (ip,port,protocol) free on the node? Checks Enderite's allocations first, then the host itself via the daemon. */
  async checkPort(nodeId: string, port: number, protocol: 'TCP' | 'UDP', bindIp: string | undefined, visible: string[] | null) {
    const node = await this.prisma.node.findUnique({ where: { id: nodeId } });
    if (!node) throw new NotFoundException('Node not found');
    const ip = bindIp ?? node.defaultBindIp;
    if (bindIp && !isIPv4(bindIp) && bindIp !== '::') throw new BadRequestException('bindIp must be an IP address');
    const rows = await this.prisma.portAllocation.findMany({ where: { nodeId, protocol, hostPort: port }, include: { server: { select: { id: true, name: true } } } });
    const owner = rows.find((r) => bindingsOverlap(r.bindIp, ip));
    if (owner) {
      const server = !visible || !owner.serverId || visible.includes(owner.serverId) ? owner.server : null;
      return { available: false, reason: `Allocated to ${server?.name ?? 'another server'}`, allocatedTo: server };
    }
    await this.nodes.assertProtocol(node);
    const r = await this.nodes.client(node).request<{ available: boolean; reason?: string }>('POST', '/v1/ports/check', { hostIp: ip, port, protocol: protocol.toLowerCase() }).catch((e) => { throw mapDaemonError(e); });
    return { available: r.available, reason: r.reason ?? null, allocatedTo: null };
  }

  private async stoppedServer(serverId: string) {
    const s = await this.servers.getFull(serverId);
    if (!STOPPED.includes(s.state)) throw new ConflictException(s.state === 'INSTALLING' ? 'The server is still installing' : 'Stop the server first: ports and networks are part of the container and apply when it is recreated');
    if (this.servers.isBusy(serverId)) throw new ConflictException('A power action is in progress');
    await this.nodes.assertProtocol(s.node);
    return s;
  }

  /** Applies a DB change and recreates the container with it in one transaction: if the daemon refuses, nothing is saved. */
  private async applyWithContainer<T>(serverId: string, change: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      const out = await change(tx);
      const fresh = await tx.server.findUniqueOrThrow({ where: { id: serverId }, include: { node: true, ports: true, networks: { include: { network: { select: { name: true } } } } } });
      if ((await this.servers.serialize({ ...fresh, installations: [] } as never)).hasJar) {
        await this.nodes.client(fresh.node).request('PUT', `/v1/servers/${serverId}`, this.servers.buildSpec(fresh, fresh.node, fresh.ports, fresh.networks), { timeoutMs: 60_000 }).catch((e) => { throw mapDaemonError(e); });
      }
      return out;
    }, TX);
  }

  async addPort(serverId: string, dto: AddPortDto, adminId: string, ip: string | null) {
    const s = await this.stoppedServer(serverId);
    if (s.ports.filter((p) => !p.isPrimary).length >= MAX_EXTRA_PORTS) throw new BadRequestException(`At most ${MAX_EXTRA_PORTS} additional ports per server`);
    if (s.ports.some((p) => p.protocol === dto.protocol && p.containerPort === dto.containerPort)) throw new ConflictException(`This server already declares ${dto.protocol.toLowerCase()}/${dto.containerPort}`);
    const bindIp = this.bind(dto.scope, s.node.defaultBindIp, dto.bindIp);
    const row = await this.applyWithContainer(serverId, async (tx) => {
      const hostPort = bindIp ? await this.servers.allocatePort(tx, s.node, bindIp, dto.hostPort, dto.protocol) : null;
      return tx.portAllocation.create({ data: { nodeId: s.nodeId, serverId, label: dto.label, protocol: dto.protocol, containerPort: dto.containerPort, hostPort, bindIp, scope: dto.scope, isPrimary: false } });
    });
    await this.audit.record({ adminId, action: 'port.add', targetType: 'server', targetId: serverId, ip, metadata: { label: dto.label, protocol: dto.protocol, containerPort: dto.containerPort, hostPort: row.hostPort, scope: dto.scope } });
    return portDto(row, s.node.fqdn);
  }

  async updatePort(serverId: string, portId: string, dto: UpdatePortDto, adminId: string, ip: string | null) {
    const s = await this.stoppedServer(serverId);
    const cur = s.ports.find((p) => p.id === portId);
    if (!cur) throw new NotFoundException('Port not found');
    const scope = (dto.scope ?? cur.scope) as Scope;
    if (!['INTERNAL', 'HOST_LOCAL', 'LAN', 'PUBLIC'].includes(scope)) throw new BadRequestException('Unsupported exposure scope');
    if (dto.bindIp && (scope === 'INTERNAL' || scope === 'HOST_LOCAL')) throw new BadRequestException('bindIp only applies to LAN/PUBLIC exposure');
    const exposureChanged = scope !== cur.scope || (dto.hostPort !== undefined && dto.hostPort !== cur.hostPort) || (dto.bindIp !== undefined && dto.bindIp !== cur.bindIp);
    if (!exposureChanged) {
      if (dto.label === undefined) return portDto(cur, s.node.fqdn);
      const row = await this.prisma.portAllocation.update({ where: { id: portId }, data: { label: dto.label } });
      return portDto(row, s.node.fqdn);
    }
    const bindIp = this.bind(scope, s.node.defaultBindIp, dto.bindIp ?? (scope === cur.scope && cur.bindIp && cur.bindIp !== '127.0.0.1' ? cur.bindIp : undefined));
    const row = await this.applyWithContainer(serverId, async (tx) => {
      const hostPort = bindIp ? await this.servers.allocatePort(tx, s.node, bindIp, dto.hostPort ?? (bindIp === cur.bindIp ? cur.hostPort ?? undefined : undefined), cur.protocol, cur.id) : null;
      return tx.portAllocation.update({ where: { id: portId }, data: { scope, bindIp, hostPort, label: dto.label } });
    });
    await this.audit.record({ adminId, action: 'port.update', targetType: 'server', targetId: serverId, ip, metadata: { portId, scope, hostPort: row.hostPort, bindIp } });
    return portDto(row, s.node.fqdn);
  }

  async removePort(serverId: string, portId: string, adminId: string, ip: string | null) {
    const s = await this.stoppedServer(serverId);
    const cur = s.ports.find((p) => p.id === portId);
    if (!cur) throw new NotFoundException('Port not found');
    if (cur.isPrimary) throw new BadRequestException('The primary Minecraft port cannot be removed (change its exposure instead)');
    await this.applyWithContainer(serverId, (tx) => tx.portAllocation.delete({ where: { id: portId } }));
    await this.audit.record({ adminId, action: 'port.remove', targetType: 'server', targetId: serverId, ip, metadata: { portId, label: cur.label, containerPort: cur.containerPort } });
    return { ok: true };
  }

  private bind(scope: Scope, nodeDefault: string, custom?: string): string | null {
    if (custom && (scope === 'INTERNAL' || scope === 'HOST_LOCAL')) throw new BadRequestException('bindIp only applies to LAN/PUBLIC exposure');
    try { return resolveBindIp(scope, nodeDefault, custom); } catch (e) { throw new BadRequestException((e as Error).message); }
  }

  // ───────────── networks ─────────────
  async listNetworks(nodeId?: string, visible: string[] | null = null) {
    const rows = await this.prisma.dockerNetwork.findMany({ where: nodeId ? { nodeId } : {}, include: { node: { select: { name: true } }, members: { include: { server: { select: { id: true, name: true, state: true } } } } }, orderBy: [{ nodeId: 'asc' }, { name: 'asc' }] });
    return rows.map((n) => this.netDto(visible ? { ...n, members: n.members.filter((m) => visible.includes(m.serverId)) } : n));
  }

  private netDto(n: Prisma.DockerNetworkGetPayload<{ include: { node: { select: { name: true } }; members: { include: { server: { select: { id: true; name: true; state: true } } } } } }>) {
    return {
      id: n.id, nodeId: n.nodeId, nodeName: n.node.name, name: n.name, kind: n.kind, internal: n.internal, subnet: n.subnet, description: n.description, createdAt: n.createdAt,
      members: n.members.map((m) => ({ serverId: m.serverId, serverName: m.server.name, state: m.server.state, aliases: m.aliases, dnsNames: [`enderite-${m.serverId}`, ...m.aliases] })),
    };
  }

  async createNetwork(dto: CreateNetworkDto, adminId: string, ip: string | null) {
    const node = await this.prisma.node.findUnique({ where: { id: dto.nodeId } });
    if (!node) throw new NotFoundException('Node not found');
    if (dto.subnet && !validSubnet(dto.subnet)) throw new BadRequestException('subnet must be an IPv4 CIDR with a prefix between /16 and /29');
    await this.nodes.assertProtocol(node);
    if (await this.prisma.dockerNetwork.findUnique({ where: { nodeId_name: { nodeId: node.id, name: dto.name } } })) throw new ConflictException(`A network named "${dto.name}" already exists on ${node.name}`);
    const id = randomUUID();
    const internal = dto.kind === 'ISOLATED';
    const r = await this.nodes.client(node).request<{ networkId: string }>('PUT', `/v1/networks/${id}`, { internal, subnet: dto.subnet ?? '' }, { timeoutMs: 30_000 }).catch((e) => { throw mapDaemonError(e); });
    try {
      await this.prisma.dockerNetwork.create({ data: { id, nodeId: node.id, name: dto.name, dockerId: r.networkId, kind: dto.kind, internal, subnet: dto.subnet ?? null, description: dto.description ?? null } });
    } catch (e) {
      await this.nodes.client(node).request('DELETE', `/v1/networks/${id}`).catch(() => undefined); // never leave an orphan Docker network behind
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException(`A network named "${dto.name}" already exists on ${node.name}`);
      throw e;
    }
    await this.audit.record({ adminId, action: 'network.create', targetType: 'network', targetId: id, ip, metadata: { name: dto.name, node: node.name, kind: dto.kind, subnet: dto.subnet } });
    return (await this.listNetworks(node.id)).find((n) => n.id === id)!;
  }

  async deleteNetwork(id: string, adminId: string, ip: string | null, visible: string[] | null) {
    const n = await this.prisma.dockerNetwork.findUnique({ where: { id }, include: { node: true, members: { include: { server: { select: { name: true } } } } } });
    if (!n) throw new NotFoundException('Network not found');
    if (n.members.length) throw new ConflictException(`Detach these servers first: ${n.members.map((m) => (!visible || visible.includes(m.serverId) ? m.server.name : 'a server you cannot see')).join(', ')}`);
    await this.nodes.assertProtocol(n.node);
    await this.nodes.client(n.node).request('DELETE', `/v1/networks/${id}`, undefined, { timeoutMs: 30_000 }).catch((e) => { throw mapDaemonError(e); });
    await this.prisma.dockerNetwork.delete({ where: { id } });
    await this.audit.record({ adminId, action: 'network.delete', targetType: 'network', targetId: id, ip, metadata: { name: n.name } });
  }

  /** Networks that hold a server the caller may not see: joining one would reach that server. */
  private async closedNetworks(networkIds: string[], visible: string[] | null): Promise<Set<string>> {
    if (!visible) return new Set();
    const rows = await this.prisma.serverNetwork.findMany({ where: { networkId: { in: networkIds }, serverId: { notIn: visible } }, select: { networkId: true } });
    return new Set(rows.map((r) => r.networkId));
  }

  async serverNetworks(serverId: string, visible: string[] | null) {
    const s = await this.servers.getFull(serverId);
    const memberships = await this.prisma.serverNetwork.findMany({ where: { serverId }, include: { network: true } });
    const primary = s.ports.find((p) => p.isPrimary);
    const onNode = await this.prisma.dockerNetwork.findMany({ where: { nodeId: s.nodeId }, orderBy: { name: 'asc' } });
    const closed = await this.closedNetworks(onNode.map((n) => n.id), visible);
    const joined = new Set(memberships.map((m) => m.networkId));
    return {
      containerName: `enderite-${serverId}`, primaryContainerPort: primary?.containerPort ?? null,
      networks: memberships.map((m) => ({ networkId: m.networkId, name: m.network.name, kind: m.network.kind, internal: m.network.internal, aliases: m.aliases, dnsNames: [`enderite-${serverId}`, ...m.aliases] })),
      available: onNode.filter((n) => joined.has(n.id) || !closed.has(n.id)).map((n) => ({ id: n.id, name: n.name, kind: n.kind, internal: n.internal })),
    };
  }

  /** Replaces the server's network memberships. The server must be stopped; the container is recreated with them. */
  async setServerNetworks(serverId: string, input: { networkId: string; aliases?: string[] }[], adminId: string, ip: string | null, visible: string[] | null) {
    // before anything else: what the caller may not reach
    const joined = new Set((await this.prisma.serverNetwork.findMany({ where: { serverId }, select: { networkId: true } })).map((m) => m.networkId));
    const [closed] = await this.closedNetworks(input.map((n) => n.networkId).filter((id) => !joined.has(id)), visible);
    if (closed) {
      const { name } = await this.prisma.dockerNetwork.findUniqueOrThrow({ where: { id: closed }, select: { name: true } });
      throw new ForbiddenException(`The network ${name} has servers you do not have access to, so you cannot add a server to it. Ask an administrator who can reach all of them.`);
    }
    const s = await this.stoppedServer(serverId);
    const ids = new Set<string>();
    for (const n of input) { if (ids.has(n.networkId)) throw new BadRequestException('Duplicate network'); ids.add(n.networkId); }
    if (input.length > 8) throw new BadRequestException('At most 8 networks per server');
    const nets = await this.prisma.dockerNetwork.findMany({ where: { id: { in: [...ids] } } });
    if (nets.length !== ids.size) throw new NotFoundException('Unknown network');
    if (nets.some((n) => n.nodeId !== s.nodeId)) throw new BadRequestException('A server can only join networks on its own node');
    // Aliases must be unique within a network, or DNS would round-robin between servers silently.
    for (const n of input) {
      const others = await this.prisma.serverNetwork.findMany({ where: { networkId: n.networkId, serverId: { not: serverId } } });
      const clash = (n.aliases ?? []).find((a) => others.some((o) => o.aliases.includes(a)));
      if (clash) throw new ConflictException(`The name "${clash}" is already used by another server in network ${nets.find((x) => x.id === n.networkId)!.name}`);
      if (new Set(n.aliases ?? []).size !== (n.aliases ?? []).length) throw new BadRequestException('Duplicate alias');
    }
    await this.applyWithContainer(serverId, async (tx) => {
      await tx.serverNetwork.deleteMany({ where: { serverId } });
      if (input.length) await tx.serverNetwork.createMany({ data: input.map((n) => ({ serverId, networkId: n.networkId, aliases: n.aliases ?? [] })) });
    });
    await this.audit.record({ adminId, action: 'server.networks', targetType: 'server', targetId: serverId, ip, metadata: { networks: nets.map((n) => n.name) } });
    return this.serverNetworks(serverId, visible);
  }
}
