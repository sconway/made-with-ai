import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    fengShuiSystem, FENG_SHUI_SCHEMA, FENG_SHUI_MEASURES, MAX_SUGGESTIONS,
    cleanFengShuiReport, fengShuiFromPixels, fengShuiFromLegacy, fengShuiApplyPlan,
    markApplied, scoreBand, scoreOf, fengShuiCardText, latestFengShuiScore,
} from '../../src/fengShuiReport.js';

const element = (level = 'balanced', score = 6) => ({ level, score, summary: 'ok', present: ['oak table'], add: ['a plant'] });

/** An answer as the model gives it: boxes in pixels of an 800×600 photo. */
function answer(suggestions) {
    return {
        score: 6,
        scores: { flow: 5, command: 4, light: 8, clutter: 7, balance: 6 },
        summary: 'A bright room whose sofa turns its back to the door.',
        strengths: ['Plenty of daylight', 'A clear walkway'],
        elementsSummary: 'Wood is low; metal is strong.',
        elements: { wood: element('low', 3), fire: element(), earth: element(), metal: element('strong', 9), water: element() },
        suggestions,
    };
}

const plant = {
    title: 'Add a plant to the bare corner.',
    principle: 'Wood element',
    why: 'A living plant softens the corner and adds wood.',
    priority: 'medium',
    change: 'area',
    instruction: 'Add a tall fiddle-leaf fig in a white ceramic pot.',
    target: 'the empty corner right of the window',
    box: { left: 600, top: 150, right: 760, bottom: 540 },
};
const sofa = {
    title: 'Turn the sofa to face the door',
    principle: 'Command position',
    why: 'Seated, you see who comes in.',
    priority: 'high',
    change: 'room',
    instruction: 'Turn the sofa so it faces the doorway, with its back to the far wall',
    target: '',
    box: { left: 0, top: 0, right: 0, bottom: 0 },
};
const habit = {
    title: 'Keep the entry clear',
    principle: 'Mouth of qi',
    why: 'Shoes by the door block the way in.',
    priority: 'low',
    change: 'advice',
    instruction: '',
    target: '',
    box: { left: 0, top: 0, right: 0, bottom: 0 },
};

test('the model is told the photo size and the three ways a suggestion can be shown', () => {
    const system = fengShuiSystem(800, 600);
    assert.match(system, /800 pixels wide and 600 pixels tall/);
    for (const word of ['"area"', '"room"', '"advice"', 'Never move or add walls, windows or doors']) assert.ok(system.includes(word), word);
    // Structured output: every field required, nothing extra.
    assert.equal(FENG_SHUI_SCHEMA.additionalProperties, false);
    const item = FENG_SHUI_SCHEMA.properties.suggestions.items;
    assert.deepEqual(item.required.sort(), Object.keys(item.properties).sort());
    assert.deepEqual(FENG_SHUI_SCHEMA.properties.scores.required, FENG_SHUI_MEASURES.map((m) => m.key));
});

test('an answer becomes a report with boxes as fractions of the photo', () => {
    const report = fengShuiFromPixels(answer([sofa, plant, habit]), 800, 600);
    assert.equal(report.score, 6);
    assert.deepEqual(report.scores, { flow: 5, command: 4, light: 8, clutter: 7, balance: 6 });
    assert.deepEqual(report.strengths, ['Plenty of daylight', 'A clear walkway']);
    assert.equal(report.elements.wood.level, 'low');
    assert.deepEqual(report.suggestions.map((s) => [s.id, s.change]), [['s1', 'room'], ['s2', 'area'], ['s3', 'advice']]);
    const area = report.suggestions[1];
    assert.equal(area.title, 'Add a plant to the bare corner');
    assert.deepEqual(area.box, [0.75, 0.25, 0.95, 0.9]);
    assert.equal(area.instruction, 'Add a tall fiddle-leaf fig in a white ceramic pot');
    assert.equal(area.target, 'the empty corner right of the window');
    // Only an area keeps a box and a target; advice has nothing to tell a model.
    assert.equal(report.suggestions[0].box, null);
    assert.equal(report.suggestions[0].target, '');
    assert.equal(report.suggestions[2].instruction, '');
});

test('an area with no usable spot is shown on the whole picture; anything with no instruction is advice', () => {
    const noBox = { ...plant, box: { left: 0, top: 0, right: 0, bottom: 0 } };
    const wholePhoto = { ...plant, box: { left: 0, top: 0, right: 800, bottom: 600 } };
    const backwards = { ...plant, box: { left: 760, top: 540, right: 600, bottom: 150 } };
    const silent = { ...sofa, instruction: '   ' };
    const report = fengShuiFromPixels(answer([noBox, wholePhoto, backwards, silent]), 800, 600);
    assert.deepEqual(report.suggestions.map((s) => s.change), ['room', 'room', 'area', 'advice']);
    assert.deepEqual(report.suggestions[2].box, [0.75, 0.25, 0.95, 0.9]);
});

test('the report is made safe: plain short text, scores 1 to 10, a few suggestions', () => {
    const noisy = answer(Array.from({ length: 10 }, (_, i) => ({ ...sofa, title: `<b>Move</b> it ${i}`, why: 'x'.repeat(900) })));
    noisy.score = 14;
    noisy.scores.flow = 0;
    noisy.summary = 'Fine "room"\n<script>alert(1)</script>';
    noisy.elements.fire = { level: 'blazing', score: 'lots' };
    const report = cleanFengShuiReport(noisy);
    assert.equal(report.score, 10);
    assert.equal('flow' in report.scores, false);
    assert.doesNotMatch(report.summary, /[<>"\n]/);
    assert.equal(report.suggestions.length, MAX_SUGGESTIONS);
    assert.doesNotMatch(report.suggestions[0].title, /[<>]/);
    assert.ok(report.suggestions[0].why.length <= 320);
    assert.deepEqual([report.elements.fire.level, report.elements.fire.score], ['balanced', 6]);
    // No score, no report.
    assert.equal(cleanFengShuiReport({ summary: 'hi' }), null);
    assert.equal(cleanFengShuiReport(null), null);
    assert.equal(fengShuiFromPixels('nope', 800, 600), null);
});

test('a report read back from storage comes out the same, applied marks included', () => {
    const report = fengShuiFromPixels(answer([sofa, plant, habit]), 800, 600);
    const applied = markApplied(report, 's2');
    assert.equal(applied.suggestions[1].applied, true);
    assert.equal(report.suggestions[1].applied, undefined, 'the original is untouched');
    const again = cleanFengShuiReport(JSON.parse(JSON.stringify(applied)));
    assert.deepEqual(again, applied);
});

test('the older gpt-4o answer becomes the same report, every suggestion on the whole picture', () => {
    const report = fengShuiFromLegacy({
        overallScore: 7,
        summary: 'Calm.',
        strengths: ['Light'],
        suggestions: [{ category: 'furniture', principle: 'Command position', description: 'Move the desk to face the door.', priority: 'high' }],
        elements: { wood: element('low', 3) },
    });
    assert.equal(report.score, 7);
    assert.deepEqual(report.scores, {});
    const [s] = report.suggestions;
    assert.deepEqual([s.title, s.change, s.instruction], ['Command position', 'room', 'Move the desk to face the door']);
    assert.equal(fengShuiFromLegacy({ summary: 'no score' }), null);
});

test('applying: one spot goes to the region edit, the room to a whole-image edit, advice nowhere', () => {
    const report = fengShuiFromPixels(answer([sofa, plant, habit]), 800, 600);
    const [room, area, advice] = report.suggestions.map(fengShuiApplyPlan);
    assert.deepEqual(room, { kind: 'room', instruction: 'Turn the sofa so it faces the doorway, with its back to the far wall.' });
    assert.equal(area.kind, 'area');
    assert.equal(area.instruction, "Add a tall fiddle-leaf fig in a white ceramic pot. Match the room's lighting and perspective.");
    assert.equal(area.target, 'the empty corner right of the window');
    assert.deepEqual(area.box, [0.75, 0.25, 0.95, 0.9]);
    assert.equal(advice, null);
    assert.equal(fengShuiApplyPlan(null), null);
});

test('scores read as a band, a card line, and the room’s newest score', () => {
    assert.deepEqual([scoreBand(8), scoreBand(5), scoreBand(2), scoreBand(null)], ['good', 'fair', 'poor', 'poor']);
    assert.deepEqual([scoreOf('7.4'), scoreOf(0), scoreOf('x'), scoreOf(12)], [7, null, null, 10]);
    assert.equal(fengShuiCardText(7), 'Feng shui 7/10');
    assert.equal(fengShuiCardText(null), '');
    const versions = [{ meta: { fengShui: { score: 4 } } }, { meta: { fengShui: { score: 8 } } }, { meta: {} }];
    assert.equal(latestFengShuiScore(versions), 8);
    assert.equal(latestFengShuiScore([{ meta: null }]), null);
    assert.equal(latestFengShuiScore('nope'), null);
});
