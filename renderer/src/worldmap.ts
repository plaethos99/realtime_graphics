/**
 * A small world map for boards: country outlines from world-atlas (Natural Earth, 1:110m), drawn with the
 * Natural Earth projection. The data is loaded on first use, so scenes without a map don't pay for it.
 */

export type XY = [number, number];

interface Topology {
  transform: { scale: XY; translate: XY };
  arcs: XY[][];
  objects: { countries: { geometries: { type: string; arcs: number[][] | number[][][]; properties: { name: string } }[] } };
}

export interface Country {
  name: string;
  /** SVG path data in map units. */
  d: string;
  box: [number, number, number, number]; // x0, y0, x1, y1
}

export interface WorldMap {
  countries: Country[];
  /** The whole map (without Antarctica). */
  box: [number, number, number, number];
  project(lat: number, lon: number): XY;
  find(name: string): Country | undefined;
}

const K = 100; // map units per projection unit: the world is about 547 x 250 units

/** Natural Earth I (Šavrič et al.), the same polynomial d3 uses. */
export function project(lat: number, lon: number): XY {
  const l = (lon * Math.PI) / 180;
  const p = (lat * Math.PI) / 180;
  const p2 = p * p;
  const p4 = p2 * p2;
  const x = l * (0.8707 - 0.131979 * p2 + p4 * (-0.013791 + p4 * (0.003971 * p2 - 0.001529 * p4)));
  const y = p * (1.007226 + p2 * (0.015085 + p4 * (-0.044475 + 0.028874 * p2 - 0.005916 * p4)));
  return [x * K, -y * K];
}

const ALIASES: Record<string, string> = {
  usa: 'United States of America', us: 'United States of America', unitedstates: 'United States of America',
  america: 'United States of America', uk: 'United Kingdom', britain: 'United Kingdom', greatbritain: 'United Kingdom',
  england: 'United Kingdom', scotland: 'United Kingdom', wales: 'United Kingdom', drc: 'Dem. Rep. Congo',
  democraticrepublicofthecongo: 'Dem. Rep. Congo', drcongo: 'Dem. Rep. Congo', republicofthecongo: 'Congo',
  czechrepublic: 'Czechia', ivorycoast: "Côte d'Ivoire", cotedivoire: "Côte d'Ivoire", bosnia: 'Bosnia and Herz.',
  bosniaandherzegovina: 'Bosnia and Herz.', centralafricanrepublic: 'Central African Rep.', southsudan: 'S. Sudan',
  dominicanrepublic: 'Dominican Rep.', westernsahara: 'W. Sahara', uae: 'United Arab Emirates', swaziland: 'eSwatini',
  eswatini: 'eSwatini', northmacedonia: 'Macedonia', burma: 'Myanmar', holland: 'Netherlands', korea: 'South Korea',
  southkorea: 'South Korea', northkorea: 'North Korea', equatorialguinea: 'Eq. Guinea', solomonislands: 'Solomon Is.',
  falklandislands: 'Falkland Is.', persia: 'Iran', siam: 'Thailand', ussr: 'Russia', sovietunion: 'Russia',
};

const key = (s: string) => s.normalize('NFD').replace(/[^\p{L}]/gu, '').toLowerCase();

function decode(topo: Topology): WorldMap {
  const [sx, sy] = topo.transform.scale;
  const [tx, ty] = topo.transform.translate;
  const arcs = topo.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]) => ((x += dx), (y += dy), [x * sx + tx, y * sy + ty] as XY));
  });
  const ring = (indexes: number[]): XY[] => {
    const pts: XY[] = [];
    for (const i of indexes) {
      const arc = i >= 0 ? arcs[i] : [...arcs[~i]].reverse();
      pts.push(...(pts.length ? arc.slice(1) : arc));
    }
    return pts;
  };
  const countries: Country[] = [];
  for (const g of topo.objects.countries.geometries) {
    const name = g.properties?.name ?? '';
    if (name === 'Antarctica') continue;
    const polygons = (g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : []) as number[][][];
    let d = '';
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const polygon of polygons) {
      for (const r of polygon) {
        // Rings that cross the date line (Russia's far east, Fiji) are unwrapped, then held at the map's edge.
        let prev: number | null = null;
        const pts = ring(r).map(([lon, lat]) => {
          let l = lon;
          if (prev !== null) while (l - prev > 180) l -= 360;
          if (prev !== null) while (prev - l > 180) l += 360;
          prev = l;
          const [x, y] = project(lat, Math.max(-180, Math.min(180, l)));
          box[0] = Math.min(box[0], x);
          box[1] = Math.min(box[1], y);
          box[2] = Math.max(box[2], x);
          box[3] = Math.max(box[3], y);
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        });
        if (pts.length > 2) d += `M${pts.join('L')}Z`;
      }
    }
    if (d) countries.push({ name, d, box });
  }
  const byKey = new Map(countries.map((c) => [key(c.name), c]));
  const find = (name: string) => {
    const k = key(name);
    const alias = ALIASES[k];
    return (alias && byKey.get(key(alias))) || byKey.get(k) || countries.find((c) => key(c.name).startsWith(k) && k.length >= 4);
  };
  const box: [number, number, number, number] = [
    Math.min(...countries.map((c) => c.box[0])),
    Math.min(...countries.map((c) => c.box[1])),
    Math.max(...countries.map((c) => c.box[2])),
    Math.max(...countries.map((c) => c.box[3])),
  ];
  return { countries, box, project, find };
}

let loading: Promise<WorldMap> | null = null;

export function loadWorld(): Promise<WorldMap> {
  loading ??= import('world-atlas/countries-110m.json').then((m) => decode((m.default ?? m) as unknown as Topology));
  return loading;
}
