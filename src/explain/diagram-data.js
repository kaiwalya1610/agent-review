'use strict';
// A model describes a diagram as data. It never writes Mermaid: anything outside these shapes and limits is dropped,
// and diagrams.js turns what is left into fixed syntax with generated ids.
const text = (v, n = 60) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : '');
const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);

function readDiagram(d) {
  if (!d || typeof d !== 'object') return null;
  const title = text(d.title, 60);
  switch (d.type) {
    case 'flow': {
      const nodes = list(d.nodes, 10).map(n => ({ id: text(n?.id, 24), label: text(n?.label), kind: ['decision', 'end'].includes(n?.kind) ? n.kind : 'step' })).filter(n => n.id && n.label);
      const ids = new Set(nodes.map(n => n.id));
      const edges = list(d.edges, 16).map(e => ({ from: text(e?.from, 24), to: text(e?.to, 24), label: text(e?.label, 24) })).filter(e => ids.has(e.from) && ids.has(e.to));
      return nodes.length > 1 && edges.length && ids.size === nodes.length ? { type: 'flow', title, nodes, edges } : null;
    }
    case 'sequence': {
      const actors = [...new Set(list(d.actors, 5).map(a => text(a, 24)).filter(Boolean))];
      const messages = list(d.messages, 10).map(m => ({ from: text(m?.from, 24), to: text(m?.to, 24), text: text(m?.text), reply: !!m?.reply })).filter(m => actors.includes(m.from) && actors.includes(m.to) && m.text);
      return actors.length > 1 && messages.length ? { type: 'sequence', title, actors, messages } : null;
    }
    case 'state': {
      const states = [...new Set(list(d.states, 8).map(s => text(s, 32)).filter(Boolean))];
      const transitions = list(d.transitions, 12).map(t => ({ from: text(t?.from, 32), to: text(t?.to, 32), label: text(t?.label, 32) })).filter(t => states.includes(t.from) && states.includes(t.to));
      return states.length > 1 && transitions.length ? { type: 'state', title, states, transitions } : null;
    }
    case 'mindmap': {
      const root = text(d.root, 32);
      const branches = list(d.branches, 5).map(b => ({ label: text(b?.label, 32), children: list(b?.children, 4).map(c => text(c, 40)).filter(Boolean) })).filter(b => b.label);
      return root && branches.length > 1 ? { type: 'mindmap', title, root, branches } : null;
    }
    case 'timeline': {
      const periods = list(d.periods, 6).map(p => ({ label: text(p?.label, 32), events: list(p?.events, 3).map(e => text(e, 40)).filter(Boolean) })).filter(p => p.label && p.events.length);
      return periods.length > 1 ? { type: 'timeline', title, periods } : null;
    }
    default: return null;
  }
}

module.exports = { readDiagram };
