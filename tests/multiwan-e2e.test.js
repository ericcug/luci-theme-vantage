'use strict';
/* End-to-End verification test for Multi-WAN by Zone and Tunnel support.
   Scenario: Medium-to-hard real-world topology:
   - Dual WAN (China Mobile cmccwan metric 10, China Telecom ctcwan metric 20) with PPPoE
   - IPv6 dynamic aliases (cmccwan_6, ctcwan_6)
   - Modem management subnets (cmcclan, ctclan with defaultroute=0, to be IGNORED)
   - IPTV zone (iptv, multicast, not WAN)
   - Tunnels (tailscale on tailscale0, singtun on tun0)
   - LAN with dual-stack IPv6 prefixes assigned from both WANs
   - Multi-wire animation, traffic calculation, and drawer deep links.
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { load, RES } = require('./luci-stub');

const model = load('vantage.model');

/* Helper to load view/vantage/overview.js with stubs */
function loadView(customUci = {}) {
	const src = fs.readFileSync(path.join(RES, 'view/vantage/overview.js'), 'utf8');
	const REPLIES = {};
	const UI = { menu: null };
	const dom = {
		content: (el, c) => {
			if (!el) return;
			el.children = Array.isArray(c) ? c : [ c ];
			el.textContent = el.children.map(x => (x && typeof x === 'object') ? (x.textContent || '') : String(x || '')).join('');
		}
	};
	const stubs = {
		view: { extend: p => p },
		rpc: {
			declare: o => function(...args) {
				const key = o.object + ' ' + o.method;
				if (key === 'uci get') {
					const cfg = args[0];
					return Promise.resolve(customUci[cfg] || {});
				}
				const f = REPLIES[key];
				return f ? f(...args) : Promise.resolve(null);
			}
		},
		poll: { add: () => {} },
		ui: UI,
		dom: dom
	};
	const params = [], values = [];
	for (const m of src.matchAll(/^'require ([\w.-]+)(?: as (\w+))?';$/gm)) {
		params.push(m[2] || m[1]);
		values.push(Object.prototype.hasOwnProperty.call(stubs, m[1]) ? stubs[m[1]] : load(m[1]));
	}
	return new Function(...params, src)(...values);
}

/* Synthetic medium-to-hard network and firewall fixtures using RFC documentation addresses */
const FIXTURE_IFACES = [
	{
		interface: 'loopback', up: true, l3_device: 'lo', device: 'lo', proto: 'static',
		'ipv4-address': [ { address: '127.0.0.1', mask: 8 } ]
	},
	{
		interface: 'lan', up: true, l3_device: 'br-lan', device: 'br-lan', proto: 'static',
		'ipv4-address': [ { address: '192.0.2.1', mask: 24 } ],
		'ipv6-prefix-assignment': [
			{ address: '2001:db8:1::', mask: 64 },
			{ address: '2001:db8:2::', mask: 64 }
		]
	},
	/* WAN 1: cmccwan */
	{
		interface: 'cmccwan', up: true, l3_device: 'pppoe-cmccwan', device: 'eth1', proto: 'pppoe', metric: 10,
		'ipv4-address': [ { address: '198.51.100.127', mask: 32, ptpaddress: '198.51.100.1' } ],
		'ipv6-address': [ { address: 'fe80::1', mask: 128 } ],
		route: [
			{ target: '0.0.0.0', mask: 0, nexthop: '198.51.100.1', source: '0.0.0.0/0' },
			{ target: '::', mask: 0, nexthop: '::', source: '::/0' }
		],
		'dns-server': [ '198.51.100.254' ]
	},
	{
		interface: 'cmccwan_6', up: true, l3_device: 'pppoe-cmccwan', device: 'pppoe-cmccwan', proto: 'dhcpv6', metric: 0,
		'ipv6-address': [ { address: '2001:db8:1:1::10', mask: 64 } ],
		'ipv6-prefix': [ { address: '2001:db8:1::', mask: 60 } ],
		route: [ { target: '::', mask: 0, nexthop: 'fe80::100', metric: 512, source: '::/0' } ],
		'dns-server': [ '2001:db8:1::1' ],
		data: { zone: 'wan' }
	},
	/* Management 1: cmcclan on eth1 (defaultroute=0, NO default route) */
	{
		interface: 'cmcclan', up: true, l3_device: 'eth1', device: 'eth1', proto: 'static', metric: 0,
		'ipv4-address': [ { address: '192.0.2.10', mask: 24 } ],
		route: []
	},
	/* WAN 2: ctcwan */
	{
		interface: 'ctcwan', up: true, l3_device: 'pppoe-ctcwan', device: 'eth0', proto: 'pppoe', metric: 20,
		'ipv4-address': [ { address: '203.0.113.63', mask: 32, ptpaddress: '203.0.113.1' } ],
		'ipv6-address': [ { address: 'fe80::2', mask: 128 } ],
		route: [
			{ target: '0.0.0.0', mask: 0, nexthop: '203.0.113.1', source: '0.0.0.0/0' },
			{ target: '::', mask: 0, nexthop: '::', source: '::/0' }
		],
		'dns-server': [ '203.0.113.254' ]
	},
	{
		interface: 'ctcwan_6', up: true, l3_device: 'pppoe-ctcwan', device: 'pppoe-ctcwan', proto: 'dhcpv6', metric: 0,
		'ipv6-address': [ { address: '2001:db8:2:1::20', mask: 64 } ],
		'ipv6-prefix': [ { address: '2001:db8:2::', mask: 60 } ],
		route: [ { target: '::', mask: 0, nexthop: 'fe80::200', metric: 512, source: '::/0' } ],
		'dns-server': [ '2001:db8:2::1' ],
		data: { zone: 'wan' }
	},
	/* Management 2: ctclan on eth0 (defaultroute=0, NO default route) */
	{
		interface: 'ctclan', up: true, l3_device: 'eth0', device: 'eth0', proto: 'static', metric: 0,
		'ipv4-address': [ { address: '192.0.2.20', mask: 24 } ],
		route: []
	},
	/* IPTV: iptv & multicast on eth2 (defaultroute=0) */
	{
		interface: 'iptv', up: true, l3_device: 'pppoe-iptv', device: 'eth2', proto: 'pppoe', metric: 0,
		'ipv4-address': [ { address: '198.51.100.50', mask: 32 } ],
		route: []
	},
	{
		interface: 'multicast', up: true, l3_device: 'eth2', device: 'eth2', proto: 'none', metric: 0,
		route: []
	},
	/* Tunnel: tailscale on tailscale0 */
	{
		interface: 'tailscale', up: true, l3_device: 'tailscale0', device: 'tailscale0', proto: 'none', metric: 0,
		route: [ { target: '198.51.100.0', mask: 24, nexthop: '0.0.0.0', source: '0.0.0.0/0' } ]
	},
	/* Tunnel: singtun on tun0 */
	{
		interface: 'singtun', up: true, l3_device: 'tun0', device: 'tun0', proto: 'none', metric: 0,
		route: []
	}
];

const FIXTURE_DEVS = {
	'eth0': { devtype: 'ethernet', speed: '1000F', carrier: true, statistics: { rx_bytes: 1000000, tx_bytes: 500000 } },
	'eth1': { devtype: 'ethernet', speed: '2500F', carrier: true, statistics: { rx_bytes: 2000000, tx_bytes: 800000 } },
	'eth2': { devtype: 'ethernet', speed: '1000F', carrier: true, statistics: { rx_bytes: 10000, tx_bytes: 5000 } },
	'br-lan': { devtype: 'bridge', 'bridge-members': [ 'eth3' ] },
	'eth3': { devtype: 'ethernet', speed: '2500F', carrier: true, statistics: { rx_bytes: 3000000, tx_bytes: 1500000 } },
	'pppoe-cmccwan': { devtype: 'ppp', statistics: { rx_bytes: 2000000, tx_bytes: 800000 } },
	'pppoe-ctcwan': { devtype: 'ppp', statistics: { rx_bytes: 1000000, tx_bytes: 500000 } },
	'pppoe-iptv': { devtype: 'ppp', statistics: { rx_bytes: 10000, tx_bytes: 5000 } },
	'tailscale0': { devtype: 'tunnel', statistics: { rx_bytes: 50000, tx_bytes: 20000 } },
	'tun0': { devtype: 'tunnel', statistics: { rx_bytes: 100000, tx_bytes: 40000 } }
};

const FIXTURE_FIREWALL = {
	zone_lan: { '.type': 'zone', name: 'lan', network: [ 'lan', 'singtun' ], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' },
	zone_wan: { '.type': 'zone', name: 'wan', network: [ 'cmcclan', 'cmccwan', 'ctclan', 'ctcwan' ], input: 'REJECT', output: 'ACCEPT', forward: 'DROP', masq: '1' },
	zone_iptv: { '.type': 'zone', name: 'iptv', network: [ 'iptv', 'multicast' ], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', masq: '1' },
	zone_tailscale: { '.type': 'zone', name: 'tailscale', network: [ 'tailscale' ], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' }
};

test('E2E: model.resolveUplinks groups by Zone, includes Tunnels, and filters management subnets', () => {
	assert.equal(typeof model.resolveUplinks, 'function', 'model.resolveUplinks must exist');
	const res = model.resolveUplinks(FIXTURE_IFACES, FIXTURE_DEVS, [], null, FIXTURE_FIREWALL);
	
	/* Must find WAN zone and Tunnel zone */
	assert.ok(res, 'result must not be null');
	assert.ok(Array.isArray(res.uplinks), 'res.uplinks must be an array');
	assert.ok(Array.isArray(res.zones), 'res.zones must be an array');

	const wanIfaces = res.uplinks.filter(u => u.zone === 'wan').map(u => u.iface);
	assert.deepEqual(wanIfaces.sort(), [ 'cmccwan', 'ctcwan' ], 'WAN zone must contain cmccwan and ctcwan');

	/* Management subnets cmcclan and ctclan must NOT be in uplinks */
	const allIfaces = res.uplinks.map(u => u.iface);
	assert.equal(allIfaces.includes('cmcclan'), false, 'cmcclan management interface must be ignored');
	assert.equal(allIfaces.includes('ctclan'), false, 'ctclan management interface must be ignored');

	/* IPTV interfaces must NOT be in uplinks */
	assert.equal(allIfaces.includes('iptv'), false, 'iptv must not be classified as internet uplink');
	assert.equal(allIfaces.includes('multicast'), false, 'multicast must not be in uplinks');

	/* Tunnels must be detected */
	const tunnelIfaces = res.uplinks.filter(u => u.isTunnel).map(u => u.iface);
	assert.ok(tunnelIfaces.includes('tailscale'), 'tailscale must be in tunnels');

	/* cmccwan must have both IPv4 and IPv6 delegated from cmccwan_6 */
	const cmcc = res.uplinks.find(u => u.iface === 'cmccwan');
	assert.ok(cmcc.ipv4.length > 0, 'cmccwan must have IPv4');
	assert.ok(cmcc.ipv6.length > 0, 'cmccwan must have IPv6 merged from cmccwan_6');
});

test('E2E: model.build provides multi-WAN uplink list and primary uplink', () => {
	const m = model.build({
		board: { model: 'Test Router' },
		info: { uptime: 1000 },
		ifaces: FIXTURE_IFACES,
		devs: FIXTURE_DEVS,
		wifi: {},
		firewall: FIXTURE_FIREWALL
	});

	assert.ok(m.uplink, 'primary uplink must be retained for backward compatibility');
	assert.equal(m.uplink.iface, 'cmccwan', 'primary uplink is the lowest metric WAN');
	assert.ok(Array.isArray(m.uplinks), 'm.uplinks must exist');
	assert.equal(m.uplinks.length, 4, 'cmccwan, ctcwan, tailscale, singtun');
});

function withDom(fn) {
	const saved = { E: global.E, document: global.document, window: global.window };
	const node = () => ({
		setAttribute() {}, appendChild() {}, removeChild() {},
		childNodes: [], children: [], style: { setProperty() {} },
		classList: { add() {}, remove() {}, toggle() {} },
		insertBefore(n) { this.childNodes.push(n); }
	});
	global.document = { createElementNS: node };
	global.window = { matchMedia: () => ({ matches: false }), requestAnimationFrame: fn => fn() };
	global.E = (tag, attrs, children) => ({
		tag,
		attrs: attrs || {},
		children: [].concat(children == null ? [] : children),
		childNodes: [].concat(children == null ? [] : children),
		style: { setProperty() {} },
		classList: { add() {}, remove() {}, toggle() {} },
		appendChild(n) { this.children.push(n); this.childNodes.push(n); },
		insertBefore(n) { this.children.push(n); this.childNodes.push(n); },
		removeChild() {}
	});
	try { return fn(); }
	finally {
		if (saved.E === undefined) delete global.E; else global.E = saved.E;
		if (saved.document === undefined) delete global.document; else global.document = saved.document;
		if (saved.window === undefined) delete global.window; else global.window = saved.window;
	}
}

test('E2E: overview view renders multi-WAN nodes and connects SVG wires', () => {
	withDom(() => {
		const view = loadView({ firewall: FIXTURE_FIREWALL });
		const self = Object.create(view);
		self.board = { model: 'Test Router' };
		self.lastRaw = {
			info: { uptime: 1000 },
			ifaces: FIXTURE_IFACES,
			devs: FIXTURE_DEVS,
			wifi: {},
			iwinfo: {},
			assoc: {},
			hapd: {},
			hapdStatus: {},
			hints: {},
			fdb: {},
			switches: {},
			switchState: {},
			firewall: FIXTURE_FIREWALL
		};
		self.aliases = Object.create(null);
		self.st = {
			rdns: {}, mdns: null, presence: { firstSeen: {} }, isNew: {},
			clientHist: {}, bestStd: {},
			staRates: {}, devRates: {
				'eth0': { rx: 500000, tx: 200000 },
				'eth1': { rx: 1500000, tx: 600000 },
				'tailscale0': { rx: 20000, tx: 5000 }
			},
			radioRates: {}, ssidRates: {}, hist: { net: {}, cpu: [] },
			cpu: { pct: 10, cores: [ 10 ] }, uplinkRate: { rx: 2000000, tx: 800000 }, temps: []
		};
		self.el = {
			root: { classList: { toggle() {}, add() {}, remove() {} } },
			path: { childNodes: [], removeChild() {}, insertBefore(n) { this.childNodes.push(n); } },
			wires: { setAttribute() {} },
			flows: { appendChild() {} },
			clients: { scrollIntoView() {} },
			filter: {}
		};
		self.paintHead = () => {};
		self.paintHealth = () => {};
		self.paintSystem = () => {};
		self.paintChart = () => {};
		self.paintRadios = () => {};
		self.paintClients = () => {};
		self.paintTalkers = () => {};
		self.paintSsids = () => {};
		self.paintDrawer = () => {};
		self.paintLive = () => {};

		self.rerender();

		assert.ok(self.m, 'model must be built');
		assert.equal(self.m.uplinks.length, 4);

		/* Check wireList generation */
		assert.ok(self.hero, 'hero must be instantiated');
		const wires = self.wireList();
		const gwWires = wires.filter(w => w.key.startsWith('up:') || w.key === 'gw');
		assert.equal(gwWires.length, 4, 'must have 4 upstream wires connecting cmccwan, ctcwan, tailscale, singtun to ap');

		/* Drawer navigation for specific WAN interface */
		const opened = [];
		self.openDrawer = (kind, id) => { opened.push([ kind, id ]); };
		self.openFromHash = view.openFromHash;

		/* Test deep links for multi-wan */
		const withLocation = (hash, fn) => {
			const saved = global.location;
			global.location = { hash, pathname: '/cgi-bin/luci/admin/dashboard', search: '' };
			try { return fn(); } finally { global.location = saved; }
		};

		withLocation('#uplink=ctcwan', () => {
			self.openFromHash();
			assert.deepEqual(opened[0], [ 'uplink', 'ctcwan' ], 'opens drawer for ctcwan');
		});
		withLocation('#uplink=tailscale', () => {
			self.openFromHash();
			assert.deepEqual(opened[1], [ 'uplink', 'tailscale' ], 'opens drawer for tailscale');
		});

		/* 4. Throughput multi-uplink tests: failure mode verification */
		/* Failure mode 1: chartSeries() only returns single uplink instead of all active uplinks */
		const seriesList = self.chartSeries();
		const uplinkSeries = seriesList.filter(s => s.dn === 1 && s.up === 2);
		assert.equal(uplinkSeries.length, 4, 'chartSeries must include all 4 uplinks when multiple uplinks exist');
		const uplinkKeys = uplinkSeries.map(s => s.key);
		assert.ok(uplinkKeys.includes('cmccwan'), 'must include cmccwan in throughput series');
		assert.ok(uplinkKeys.includes('ctcwan'), 'must include ctcwan in throughput series');
		assert.ok(uplinkKeys.includes('tailscale'), 'must include tailscale in throughput series');
		assert.ok(uplinkKeys.includes('singtun'), 'must include singtun in throughput series');

		/* Failure mode 2: ingest only samples primary uplink into hist.net, leaving other uplinks empty */
		const prevTime = Date.now() - 5000;
		self.st.devPrev = {
			'eth0': { at: prevTime, rx: 0, tx: 0 },
			'eth1': { at: prevTime, rx: 0, tx: 0 },
			'tailscale0': { at: prevTime, rx: 0, tx: 0 },
			'tun0': { at: prevTime, rx: 0, tx: 0 }
		};
		self.lastRaw.devs = {
			'eth0': { statistics: { rx_bytes: 5000000, tx_bytes: 2000000 } },
			'eth1': { statistics: { rx_bytes: 15000000, tx_bytes: 6000000 } },
			'tailscale0': { statistics: { rx_bytes: 200000, tx_bytes: 50000 } },
			'tun0': { statistics: { rx_bytes: 300000, tx_bytes: 80000 } }
		};
		self.ingest(self.lastRaw);

		assert.ok(self.st.hist.net.cmccwan && self.st.hist.net.cmccwan.length > 0, 'cmccwan must have history in hist.net');
		assert.ok(self.st.hist.net.ctcwan && self.st.hist.net.ctcwan.length > 0, 'ctcwan must have history in hist.net');
		assert.ok(self.st.hist.net.tailscale && self.st.hist.net.tailscale.length > 0, 'tailscale must have history in hist.net');
		assert.ok(self.st.hist.net.singtun && self.st.hist.net.singtun.length > 0, 'singtun must have history in hist.net');
		assert.ok(self.st.hist.net.uplink && self.st.hist.net.uplink.length > 0, 'primary uplink alias must be preserved in hist.net');

		/* Failure mode 3: paintChart crashes or fails to render when multiple uplinks exist */
		self.paintChart = view.paintChart;
		self.ui = { hover: null };
		self.el.chartRows = { children: [] };
		self.el.chartX = { children: [] };
		self.el.chartSub = {};
		self.el.chartOver = { appendChild() {}, getBoundingClientRect: () => ({ left: 0, width: 600 }) };
		self.chartStyle = 'overlay';
		assert.doesNotThrow(() => {
			self.paintChart();
		}, 'paintChart must succeed with multi-uplink series');
		assert.equal(self.chartMeta.rows.length, 4, 'chartMeta.rows must have 4 rows for the 4 uplinks');
	});
});
