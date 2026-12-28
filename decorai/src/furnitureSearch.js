// Finding furniture in the list by what people call it, here and in Britain.
import { setWords } from './furnitureSets.js';
import { fold } from './library.js';

/** What else each piece is called, apart from its name in the list. */
export const OTHER_NAMES = {
    sofa: 'couch, settee, three seater, 3 seater, chesterfield', armchair: 'accent chair, easy chair, club chair, lounge chair, wingback, seat', 'coffee-table': 'cocktail table, center table, centre table',
    'floor-plant': 'potted plant, pot plant, houseplant, tree, greenery', 'tv-stand': 'television, telly, media console, media unit, entertainment center, entertainment centre, tv unit, tv cabinet', bookshelf: 'bookcase, shelves, shelving, shelf unit',
    loveseat: 'couch, small sofa, two seater, 2 seater, settee', sectional: 'couch, corner sofa, l shaped sofa, settee', recliner: 'reclining chair, armchair, lounge chair', ottoman: 'footstool, foot stool, pouf, pouffe, hassock',
    'side-table': 'end table, lamp table, occasional table', 'console-table': 'hall table, hallway table, entry table, entryway table, sofa table', 'area-rug': 'carpet', 'round-rug': 'circular rug, carpet',
    fireplace: 'hearth, wood burner, log burner, mantel', piano: 'keyboard, grand, upright', 'pool-table': 'billiards, billiard table, snooker, games table',
    'queen-bed': 'double bed', 'king-bed': 'double bed, super king', 'twin-bed': 'single bed', 'full-bed': 'double bed', 'bunk-bed': 'bunks, loft bed, kids bed, childrens bed',
    nightstand: 'bedside table, bedside cabinet, night table', dresser: 'chest of drawers, bureau, drawers', wardrobe: 'closet, armoire, cupboard, clothes', crib: 'cot, baby bed, cradle, nursery', vanity: 'dressing table, makeup table, make up',
    bench: 'seat, window seat, bed end', 'floor-mirror': 'full length mirror, standing mirror',
    'dining-table': 'kitchen table, dinner table', 'dining-chair': 'kitchen chair, seat', buffet: 'sideboard, credenza, server', 'round-table': 'circular table, dining table, kitchen table', 'dining-set': 'dining set, kitchen table, dinner table',
    'bar-stool': 'counter stool, breakfast stool, kitchen stool', 'china-cabinet': 'hutch, display cabinet, welsh dresser, crockery',
    fridge: 'fridge freezer, icebox', stove: 'cooker, oven, range, hob, cooktop', 'sink-kitchen': 'basin, tap, faucet', dishwasher: 'dish washer', counter: 'countertop, worktop, work surface, base cabinet, cupboard',
    'kitchen-island': 'breakfast bar', 'wall-oven': 'built in oven, cooker', pantry: 'larder, cupboard, tall cabinet', washer: 'washer, clothes washer, laundry', dryer: 'tumble dryer, tumble drier, clothes dryer, laundry',
    toilet: 'wc, loo, lavatory, commode, water closet', bathtub: 'tub', shower: 'shower cubicle, shower enclosure', 'sink-bath': 'basin, washbasin, wash basin, vanity, tap, faucet', 'towel-holder': 'towel rail, towel rack, towel bar, towel ring',
    'floor-mat': 'bath mat, bathmat, bath rug, doormat, door mat', 'double-vanity': 'his and hers, twin sinks, double basin, washbasin', 'freestanding-tub': 'bathtub, soaking tub, clawfoot tub, roll top bath', 'walk-in-shower': 'wet room, large shower', bidet: 'washlet',
    'light-fixture': 'ceiling light, pendant light, lamp, downlight, spotlight', 'floor-lamp': 'standard lamp, standing lamp, light', chandelier: 'ceiling light, pendant light', 'ceiling-fan': 'ventilator',
    desk: 'writing table, computer desk, workstation, bureau', 'office-chair': 'desk chair, computer chair, swivel chair, task chair', 'filing-cabinet': 'file cabinet, files, drawers', 'corner-desk': 'l shaped desk, computer desk, workstation', 'conference-table': 'meeting table, boardroom table',
};

const wordsIn = (text) => fold(text).split(/[^a-z0-9]+/).filter(Boolean);
/** "Chairs" is also "chair", and "couches" "couch" and "shelves" "shelf". */
const formsOf = (word) => [word, ...(word.length > 3 && /[^s]s$/.test(word) ? [word.slice(0, -1)] : []), ...(/(ch|sh|x|ss)es$/.test(word) ? [word.slice(0, -2)] : []), ...(/[a-z]{2}ves$/.test(word) ? [`${word.slice(0, -3)}f`] : [])];

/**
 * How well something fits what's typed: 0 by its name, 1 by another name, 2 by part of a word in its name,
 * 3 by where it goes or what's in it, or -1. Every word has to be there, in any order, as the start of one: "loo"
 * isn't for a "floor plant".
 */
function fit(query, { name, others = '', rest = '' }) {
    const typed = wordsIn(query), run = typed.join('');
    if (!run) return -1;
    const startsIn = (text) => { const words = wordsIn(text); return (w) => words.some((word) => word.startsWith(w)); };
    const inName = startsIn(name), inOthers = startsIn(others), inRest = startsIn(rest), within = (w) => w.length > 3 && fold(name).includes(w);
    const all = (...tests) => typed.every((word) => formsOf(word).some((w) => tests.some((test) => test(w))));
    if (all(inName)) return 0;
    // "Arm chair" and "tvstand": the same but for the spaces
    if (all(inName, inOthers) || (run.length > 3 && [name, ...others.split(',')].some((text) => wordsIn(text).join('').startsWith(run)))) return 1;
    if (all(inName, inOthers, within)) return 2;
    return all(inName, inOthers, within, inRest) ? 3 : -1;
}

/**
 * The pieces and sets for what's typed, the best first; everything, as it's listed, if nothing is.
 * @returns {{ pieces: Array<object>, sets: Array<object> }}
 */
export function searchFurniture(query, library, sets) {
    if (!String(query).trim()) return { pieces: library, sets };
    const best = (items, words) => items.map((item) => ({ item, at: fit(query, words(item)) })).filter(({ at }) => at >= 0).sort((a, b) => a.at - b.at).map(({ item }) => item);
    return {
        pieces: best(library, (f) => ({ name: f.name, others: OTHER_NAMES[f.id], rest: f.category })),
        sets: best(sets, (set) => ({ name: set.name, others: [...new Set(set.pieces.map(([id]) => OTHER_NAMES[id]))].join(', '), rest: setWords(set, library) })),
    };
}
