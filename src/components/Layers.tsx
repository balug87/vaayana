import { LAYERS } from '../domain/layers';
import type { LibrarySnapshot } from '../domain/types';
import { Brain, Flame, Heart, Orbit, Compass, Moon } from 'lucide-react';

const DETAILS = [
  { icon: Brain, color: '#546985', examples: 'Focus, logic, emotional regulation, decision-making, core identity.', question: 'How do I think and understand myself?' },
  { icon: Flame, color: '#b77b48', examples: 'Cookbooks, a programming reference, immediate tactical help.', question: 'What do I need to do right now?' },
  { icon: Heart, color: '#8c795b', examples: 'Energy, sleep, movement, nutrition, longevity. Not a medical endorsement.', question: 'How do I care for the body I live in?' },
  { icon: Orbit, color: '#727d69', examples: 'Big history, systems, unfamiliar worldviews, creative cross-pollination.', question: 'What else could be true?' },
  { icon: Compass, color: '#a26d58', examples: 'Finance, management, architecture, or sustained programming expertise.', question: 'What field do I want to understand deeply?' },
  { icon: Moon, color: '#8a7183', examples: 'Fiction, biographies, empathy, emotional simulation, restorative stories.', question: 'Where can I wander and feel restored?' },
];
export default function Layers({ snapshot, onSelect }: { snapshot: LibrarySnapshot; onSelect: (id: string) => void }) {
  return <>
    <div className="page-heading"><div><h1>Layers</h1><p>Group books by why you read them, not by genre.</p></div></div>
    <div className="layers-grid">{LAYERS.map((layer, i) => { const detail = DETAILS[i]; const Icon = detail.icon; const books = snapshot.books.filter(b => b.primaryLayer === layer.id || b.secondaryLayers.includes(layer.id)); return <article className="layer-card" key={layer.id} style={{ '--layer-color': detail.color } as React.CSSProperties}><div className="layer-card-top"><span className="layer-symbol"><Icon size={16} strokeWidth={1.75} /></span><span className="layer-number">0{i + 1}</span></div><h2>{layer.name}</h2><p className="layer-question">{detail.question}</p><p>{layer.purpose}</p><p className="small-print">{detail.examples}</p><div className="layer-books">{books.length ? books.slice(0, 3).map(b => <button className="text-button" key={b.id} onClick={() => onSelect(b.id)}>{b.title} ↗</button>) : <span>No books.</span>}</div></article>; })}</div>
  </>;
}
