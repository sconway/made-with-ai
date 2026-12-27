// Furniture that goes together, added to a plan in one go. Each piece is then an
// ordinary one, to move or take away on its own.

/**
 * `pieces` are [typeId, middle x, middle y, turn, width, height] in feet. Its back is
 * to the north, and a turn of 90 puts that to the east; sizes are the list's unless given.
 */
export const FURNITURE_SETS = [
    { id: 'set-seating', name: 'Sofa and Armchairs', category: 'living', pieces: [['area-rug', 0, 4, 0, 10, 6], ['sofa', 0, 0, 0], ['side-table', -4.5, 0, 0], ['side-table', 4.5, 0, 0], ['coffee-table', 0, 4, 0], ['armchair', -5.3, 4, 270], ['armchair', 5.3, 4, 90]] },
    { id: 'set-tv', name: 'Sofa and TV', category: 'living', pieces: [['area-rug', 0, 4, 0], ['sofa', 0, 0, 0], ['coffee-table', 0, 4, 0], ['tv-stand', 0, 9.75, 180]] },
    { id: 'set-queen', name: 'Queen Bed and Nightstands', category: 'bedroom', pieces: [['queen-bed', 0, 3.25, 0], ['nightstand', -3.75, 1, 0], ['nightstand', 3.75, 1, 0]] },
    { id: 'set-king', name: 'King Bed and Nightstands', category: 'bedroom', pieces: [['king-bed', 0, 3.25, 0], ['nightstand', -4.5, 1, 0], ['nightstand', 4.5, 1, 0]] },
    { id: 'set-twins', name: 'Twin Beds and Nightstand', category: 'bedroom', pieces: [['twin-bed', -3, 3.25, 0], ['nightstand', 0, 1, 0], ['twin-bed', 3, 3.25, 0]] },
    { id: 'set-dining-4', name: 'Dining Table for 4', category: 'dining', pieces: [['dining-table', 0, 0, 0, 5, 3], ...[-1.2, 1.2].flatMap((x) => [['dining-chair', x, -1.9, 0], ['dining-chair', x, 1.9, 180]])] },
    { id: 'set-round-4', name: 'Round Table for 4', category: 'dining', pieces: [['round-table', 0, 0, 0], ['dining-chair', 0, -2.4, 0], ['dining-chair', 2.4, 0, 90], ['dining-chair', 0, 2.4, 180], ['dining-chair', -2.4, 0, 270]] },
    { id: 'set-dining-8', name: 'Dining Table for 8', category: 'dining', pieces: [['dining-table', 0, 0, 0, 8, 3.5], ...[-2.5, 0, 2.5].flatMap((x) => [['dining-chair', x, -2.15, 0], ['dining-chair', x, 2.15, 180]]), ['dining-chair', -4.4, 0, 270], ['dining-chair', 4.4, 0, 90]] },
    { id: 'set-kitchen', name: 'Kitchen Wall', category: 'kitchen', pieces: [['fridge', 1.5, 1.5, 0], ['counter', 4.25, 1, 0, 2.5], ['sink-kitchen', 7, 1, 0], ['dishwasher', 9.5, 1, 0], ['stove', 11.75, 1.25, 0], ['counter', 14, 1, 0, 2]] },
    { id: 'set-island', name: 'Island and Stools', category: 'kitchen', pieces: [['kitchen-island', 0, 0, 0], ...[-2, 0, 2].map((x) => ['bar-stool', x, 1.8, 180])] },
    { id: 'set-laundry', name: 'Washer and Dryer', category: 'kitchen', pieces: [['washer', 1.1, 1.25, 0], ['dryer', 3.3, 1.25, 0]] },
    { id: 'set-bathroom', name: 'Sink, Toilet and Bath', category: 'bathroom', pieces: [['sink-bath', 1, 0.75, 0], ['toilet', 3.6, 1.25, 0], ['bathtub', 6.25, 2.5, 0]] },
    { id: 'set-desk', name: 'Desk and Chair', category: 'office', pieces: [['desk', 0, 1.25, 0], ['office-chair', 0, 3.1, 180]] },
    { id: 'set-meeting', name: 'Meeting Table for 8', category: 'office', pieces: [['conference-table', 0, 0, 0], ...[-2.6, 0, 2.6].flatMap((x) => [['office-chair', x, -2.6, 0], ['office-chair', x, 2.6, 180]]), ['office-chair', -4.6, 0, 270], ['office-chair', 4.6, 0, 90]] },
];

/**
 * What a set, or a single piece from the list, puts on the plan, in feet from its own
 * top left corner.
 * @returns {{ width: number, height: number, pieces: Array<{ template: object, x: number, y: number, width: number, height: number, rotation: number }> }}
 */
export function layOut(template, library) {
    const pieces = (template.pieces || [[template.id, 0, 0, 0]]).map(([id, x, y, rotation, w, h]) => {
        const piece = library.find((f) => f.id === id), width = w || piece.width, height = h || piece.height, across = rotation % 180 !== 0;
        return { template: piece, x: x - width / 2, y: y - height / 2, width, height, rotation, half: across ? [height / 2, width / 2] : [width / 2, height / 2], middle: [x, y] };
    });
    const [left, top] = [0, 1].map((i) => Math.min(...pieces.map((p) => p.middle[i] - p.half[i])));
    const [right, bottom] = [0, 1].map((i) => Math.max(...pieces.map((p) => p.middle[i] + p.half[i])));
    return { width: right - left, height: bottom - top, pieces: pieces.map(({ half, middle, ...p }) => ({ ...p, x: p.x - left, y: p.y - top })) };
}

/** What a search finds a set by: its name, its room, and what's in it. */
export const setWords = (set, library) => `${set.name} ${set.category} set ${layOut(set, library).pieces.map((p) => p.template.name).join(' ')}`;

/** A set from above, for the list. */
export function setPicture(set, library, urlOf) {
    const { width, height, pieces } = layOut(set, library);
    const images = pieces.map((p) => `<image href="${urlOf(p.template.id)}" x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}" preserveAspectRatio="none" transform="rotate(${p.rotation} ${p.x + p.width / 2} ${p.y + p.height / 2})"/>`);
    return `<svg viewBox="0 0 ${width} ${height}" aria-hidden="true">${images.join('')}</svg>`;
}
