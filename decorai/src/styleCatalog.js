/**
 * The design styles on the configure screen, and which free model can draw
 * each one (COMPETITIVE_PLAN.md, Phase 2 item 12: "Expand to 30+ styles").
 *
 * Each style has:
 *   id          stable; saved nowhere yet, but keep it stable anyway
 *   name        the tile label, and what saved designs show as their title
 *   group       which heading it sits under when all styles are shown
 *   popular     shown before "All styles" is opened
 *   swatches    four colors that read as the style, shown as the "From the
 *               style" option under Colors (not sent)
 *   promptText  what the model is told. The first ten are unchanged from
 *               before: saved designs store this text, and the library finds
 *               the style's name by matching it exactly (getDesignStyleLabel).
 *
 * Each style's tile shows a photo: the sample apartment furnished in that
 * style by the app's own prompt (styleThumbnail; made by
 * scripts/make-style-thumbnails.mjs).
 *
 * Plain data, unit-tested in test/unit/styleCatalog.test.mjs; main.js uses it.
 */

/** Headings, in the order they're shown. */
export const STYLE_GROUPS = [
    { id: 'modern', name: 'Modern & minimal' },
    { id: 'natural', name: 'Natural & cozy' },
    { id: 'classic', name: 'Classic & elegant' },
    { id: 'bold', name: 'Bold & eclectic' },
];

export const DESIGN_STYLES = [
    // ── The original ten (promptText unchanged) ──
    {
        id: 'modern-minimalist', name: 'Minimalist', group: 'modern', popular: true,
        swatches: ['#F5F3EF', '#D9D6D0', '#9A9690', '#2E2D2B'],
        promptText: 'modern minimalist style with clean lines, neutral colors, uncluttered surfaces, and simple functional furniture',
    },
    {
        id: 'scandinavian', name: 'Scandinavian', group: 'natural', popular: true,
        swatches: ['#F6F3EC', '#E0D6C6', '#C8A77E', '#7C8A86'],
        promptText: 'Scandinavian hygge style with light wood, cozy textures, soft neutrals, and warm natural elements',
    },
    {
        id: 'industrial', name: 'Industrial', group: 'modern', popular: false,
        swatches: ['#8C8A86', '#4A4744', '#2A2826', '#8E5B3A'],
        promptText: 'industrial style with exposed metal accents, raw concrete surfaces, dark tones, and urban loft aesthetics',
    },
    {
        id: 'bohemian', name: 'Bohemian', group: 'bold', popular: true,
        swatches: ['#B5562E', '#D9A441', '#2F6B5E', '#7A3B52'],
        promptText: 'bohemian boho style with rich jewel tones, layered patterned textiles, eclectic global-inspired decor, and abundant plants',
    },
    {
        id: 'mid-century', name: 'Mid-Century', group: 'modern', popular: true,
        swatches: ['#8A5A36', '#D99A2B', '#2F6F6A', '#E9E2D4'],
        promptText: 'mid-century modern style with organic curved furniture, warm walnut wood, tapered legs, and retro 1950s–60s design elements',
    },
    {
        id: 'traditional', name: 'Traditional', group: 'classic', popular: false,
        swatches: ['#5A3A28', '#8C2F2F', '#1F3550', '#E8DCC4'],
        promptText: 'traditional classic style with rich dark wood furniture, ornate details, warm jewel-tone fabrics, and timeless elegant decor',
    },
    {
        id: 'coastal', name: 'Coastal', group: 'natural', popular: true,
        swatches: ['#F7F5EF', '#A9C8DD', '#D9C7A3', '#4F6D8C'],
        promptText: 'coastal beach house style with light blues, sandy neutrals, natural rattan and driftwood textures, and airy breezy atmosphere',
    },
    {
        id: 'farmhouse', name: 'Farmhouse', group: 'natural', popular: true,
        swatches: ['#F3EFE6', '#B99A73', '#6B5B4B', '#2E2E2E'],
        promptText: 'modern farmhouse style with shiplap walls, distressed wood, vintage-inspired furniture, cozy textiles, and rustic charm',
    },
    {
        id: 'art-deco', name: 'Art Deco', group: 'bold', popular: false,
        swatches: ['#1E1E24', '#C9A24B', '#1E6B52', '#6A2C3E'],
        promptText: 'Art Deco style with bold geometric patterns, gold and brass accents, jewel tones, luxurious velvet fabrics, and glamorous drama',
    },
    {
        id: 'japandi', name: 'Japandi', group: 'modern', popular: true,
        swatches: ['#EFE9DF', '#C9B79C', '#8A7560', '#3B3631'],
        promptText: 'Japandi style blending Japanese wabi-sabi minimalism with Scandinavian coziness using natural materials, muted earthy tones, and serene simplicity',
    },

    // ── Modern & minimal ──
    {
        id: 'contemporary', name: 'Contemporary', group: 'modern', popular: false,
        swatches: ['#F2F1EE', '#BFBCB6', '#3D3D3D', '#2C4A6B'],
        promptText: 'contemporary style with sleek low-profile furniture, smooth surfaces, a restrained neutral base with one confident accent color, and sculptural lighting',
    },
    {
        id: 'warm-minimalist', name: 'Warm Minimalist', group: 'modern', popular: false,
        swatches: ['#F3ECE2', '#DCC8AE', '#B08A62', '#6E5643'],
        promptText: 'warm minimalist style with few carefully chosen pieces, soft rounded forms, creamy whites, warm beige and light oak, linen and boucle textures, and calm empty space',
    },
    {
        id: 'modern-organic', name: 'Modern Organic', group: 'modern', popular: true,
        swatches: ['#EEE7DC', '#C4A484', '#7D7A5C', '#4A3B2F'],
        promptText: 'Modern Organic style with curved natural-wood furniture, stone and clay accents, linen and wool textiles, earthy muted colors, and plenty of greenery',
    },
    {
        id: 'desert-modern', name: 'Desert Modern', group: 'modern', popular: false,
        swatches: ['#EAD9C2', '#C98B5E', '#9C5A3C', '#6B7A5A'],
        promptText: 'desert modernist style with low-slung furniture, sun-baked terracotta and sand tones, warm leather, natural stone, and sculptural cacti',
    },
    {
        id: 'brutalist', name: 'Brutalist', group: 'modern', popular: false,
        swatches: ['#B9B6B0', '#8E8B86', '#5A5855', '#2B2A28'],
        promptText: 'brutalist-inspired style with monolithic blocky furniture, raw concrete and stone textures, chunky solid wood, a muted grey palette, and stark sculptural forms',
    },

    // ── Natural & cozy ──
    {
        id: 'wabi-sabi', name: 'Wabi-Sabi', group: 'natural', popular: false,
        swatches: ['#E6DED2', '#BBA98F', '#8B7A66', '#4F4840'],
        promptText: 'wabi-sabi style embracing imperfection, with handmade ceramics, aged and weathered wood, limewash textures, rough linen, and a quiet earthy palette',
    },
    {
        id: 'rustic', name: 'Rustic', group: 'natural', popular: false,
        swatches: ['#8B5E3C', '#5C3B26', '#C9B08C', '#5E6B4A'],
        promptText: 'rustic style with reclaimed and rough-hewn timber, wrought iron details, stone accents, chunky knit throws, and warm cabin-like comfort',
    },
    {
        id: 'cottagecore', name: 'Cottagecore', group: 'natural', popular: false,
        swatches: ['#F4EDE1', '#E7C6C0', '#A8B79A', '#8C6A4F'],
        promptText: 'cottagecore style with vintage painted furniture, floral and gingham fabrics, dried flowers, soft pastel colors, and a cozy countryside cottage feel',
    },
    {
        id: 'mediterranean', name: 'Mediterranean', group: 'natural', popular: false,
        swatches: ['#F5EFE4', '#C9643F', '#2F5D8A', '#7D8B5A'],
        promptText: 'Mediterranean style with whitewashed textures, terracotta and warm clay tones, cobalt blue accents, rustic wood, woven baskets, and olive trees',
    },
    {
        id: 'biophilic', name: 'Biophilic', group: 'natural', popular: false,
        swatches: ['#E9E6DA', '#7E9C6F', '#3F5E45', '#9C7B58'],
        promptText: 'biophilic style filled with lush indoor plants, natural wood and stone, organic shapes, green and earth tones, and a calm nature-connected atmosphere',
    },
    {
        id: 'tropical', name: 'Tropical', group: 'natural', popular: false,
        swatches: ['#F3EEDF', '#2F6B4F', '#C9A86A', '#D97A4E'],
        promptText: 'tropical resort style with rattan and teak furniture, large palm and banana-leaf plants, botanical prints, breezy linen, and warm sunny colors',
    },

    // ── Classic & elegant ──
    {
        id: 'transitional', name: 'Transitional', group: 'classic', popular: false,
        swatches: ['#F1EEE8', '#CFC7BA', '#8F8578', '#3E4A57'],
        promptText: 'Transitional style balancing classic and contemporary, with comfortable tailored furniture, soft greige and taupe tones, subtle texture, and understated elegance',
    },
    {
        id: 'french-country', name: 'French Country', group: 'classic', popular: false,
        swatches: ['#F2ECE0', '#C8B899', '#9AAEC0', '#7A6A55'],
        promptText: 'French country style with curved carved-wood furniture, toile and linen fabrics, distressed cream paint finishes, soft blues and lavender, and Provençal charm',
    },
    {
        id: 'parisian', name: 'Parisian', group: 'classic', popular: false,
        swatches: ['#F7F4EE', '#D8CFC2', '#C9A86A', '#2B2B2B'],
        promptText: 'Parisian apartment style with elegant vintage furniture, a gilded mirror, velvet upholstery, layered art, and a light, effortlessly chic feel',
    },
    {
        id: 'english-country', name: 'English Country', group: 'classic', popular: false,
        swatches: ['#EDE4D3', '#8E3B3B', '#4F6B4A', '#C9A76E'],
        promptText: 'English country house style with chintz and floral upholstery, antique wood furniture, plaid throws, layered rugs, and a lived-in, collected warmth',
    },
    {
        id: 'hamptons', name: 'Hamptons', group: 'classic', popular: false,
        swatches: ['#FAFAF7', '#DCE3E8', '#1F3550', '#C7B9A0'],
        promptText: 'Hamptons style with crisp white slipcovered sofas, navy and soft blue accents, natural jute rugs, polished nickel, and relaxed upscale seaside elegance',
    },
    {
        id: 'shaker', name: 'Shaker', group: 'classic', popular: false,
        swatches: ['#F1EBDF', '#C49A6C', '#6E7F73', '#3E3A34'],
        promptText: 'Shaker style with simple handcrafted solid-wood furniture, peg rails, ladder-back chairs, muted sage and cream colors, and honest uncluttered craftsmanship',
    },
    {
        id: 'dark-academia', name: 'Dark Academia', group: 'classic', popular: false,
        swatches: ['#2F2A26', '#5A3A28', '#3E4A3A', '#B08D57'],
        promptText: 'dark academia style with deep wood bookshelves full of books, leather armchairs, brass reading lamps, rich dark greens and browns, and a scholarly library mood',
    },

    // ── Bold & eclectic ──
    {
        id: 'maximalist', name: 'Maximalist', group: 'bold', popular: false,
        swatches: ['#7A2E4A', '#2E6B8A', '#E0A63A', '#2F5E3E'],
        promptText: 'maximalist style with bold saturated colors, layered patterns, a gallery wall of art, abundant collected objects, and joyful more-is-more personality',
    },
    {
        id: 'eclectic', name: 'Eclectic', group: 'bold', popular: false,
        swatches: ['#E6D9C3', '#C0573E', '#2D6E7E', '#3A3A3A'],
        promptText: 'eclectic style mixing furniture from different eras, vintage finds with modern pieces, unexpected color pairings, and a curated, personal look',
    },
    {
        id: 'hollywood-regency', name: 'Hollywood Regency', group: 'bold', popular: false,
        swatches: ['#1A1A1A', '#F4F1EC', '#D8A7B1', '#C9A24B'],
        promptText: 'Hollywood Regency style with plush velvet seating, mirrored and lacquered furniture, gold accents, high-contrast black and white, and glamorous statement lighting',
    },
    {
        id: 'memphis', name: 'Memphis', group: 'bold', popular: false,
        swatches: ['#F2C14E', '#E86A5E', '#3BA6A0', '#1E1E1E'],
        promptText: 'Memphis design style with playful geometric furniture, bright primary and pastel colors, squiggle and terrazzo patterns, and bold 1980s postmodern shapes',
    },
    {
        id: 'seventies-retro', name: '70s Retro', group: 'bold', popular: false,
        swatches: ['#C0662B', '#D9A43A', '#6B6B2E', '#5A3A28'],
        promptText: '1970s retro style with low curvy sofas, burnt orange, mustard and olive tones, shag rugs, smoked glass, and warm groovy lighting',
    },
    {
        id: 'moroccan', name: 'Moroccan', group: 'bold', popular: false,
        swatches: ['#B4472E', '#2A5D8A', '#D9A441', '#F1E6D2'],
        promptText: 'Moroccan style with low floor cushions, intricate patterned tiles, carved wood, brass lanterns, rich spice colors, and layered kilim rugs',
    },
];

export const popularStyles = () => DESIGN_STYLES.filter((s) => s.popular);

/** Styles under each heading, in the order they're shown. */
export function stylesByGroup() {
    return STYLE_GROUPS.map((g) => ({ ...g, styles: DESIGN_STYLES.filter((s) => s.group === g.id) }));
}

export const findStyle = (id) => DESIGN_STYLES.find((s) => s.id === id) || null;

// ── Which free model can draw a style ──────────────────────────────────────

export const PROPLABS_STYLE_FALLBACK = 'Default (AI decides)';

/**
 * proplabs/virtual-staging's `furniture_style` enum, matched from free-form
 * prompt text. Anything unrecognised falls through to the model's default.
 */
export function mapPromptToProplabsStyle(prompt) {
    const text = (prompt || '').toLowerCase();
    // Order matters — longer/more-specific names first.
    if (/mid-?century/.test(text)) return 'Mid-Century Modern';
    if (/scandinavian oasis/.test(text)) return 'Scandinavian Oasis';
    if (/scandinavian/.test(text)) return 'Scandinavian';
    if (/transitional luxury/.test(text)) return 'Transitional Luxury';
    if (/transitional/.test(text)) return 'Transitional';
    if (/modern organic/.test(text)) return 'Modern Organic';
    if (/b&w modern|black and white modern/.test(text)) return 'B&W Modern';
    if (/nyc modern|new york modern/.test(text)) return 'NYC Modern';
    if (/farmhouse hacienda/.test(text)) return 'Farmhouse Hacienda';
    if (/farmhouse/.test(text)) return 'Farmhouse';
    if (/metro industrial/.test(text)) return 'Metro Industrial';
    if (/urban industrial|industrial/.test(text)) return 'Urban Industrial';
    if (/coastal|beach/.test(text)) return 'Coastal';
    if (/traditional/.test(text)) return 'Traditional';
    if (/rustic/.test(text)) return 'Rustic';
    if (/modern/.test(text)) return 'Modern';
    return PROPLABS_STYLE_FALLBACK;
}

/**
 * Does proplabs' enum have a faithful slot for this style? Its vocabulary
 * doesn't line up with ours: Bohemian has no equivalent, Japandi collapses
 * onto "Scandinavian", and Minimalist lands on "Modern" because its prompt
 * contains the word. Sending those through the enum silently draws a
 * *different* style than the one tapped, so they go to the prompt-capable
 * model instead. The enum name must contain the style's own name:
 * "Mid-Century" → "Mid-Century Modern" is faithful, "Japandi" → "Scandinavian"
 * is not.
 */
export function proplabsCanExpressStyle(styleObj) {
    if (!styleObj) return true; // no style picked → nothing to lose
    const mapped = mapPromptToProplabsStyle(styleObj.promptText);
    if (mapped === PROPLABS_STYLE_FALLBACK) return false;
    const ours = styleObj.name.toLowerCase().replace(/[^a-z]/g, '');
    const theirs = mapped.toLowerCase().replace(/[^a-z]/g, '');
    return theirs.includes(ours);
}

/**
 * What the app asks for when an empty room is furnished with no items picked
 * (generatePromptsWithItems in main.js). The style thumbnails are made with
 * this same text, so a tile shows what that style really produces.
 */
export const FURNISH_EMPTY_ROOM_PROMPT = 'Edit the image: furnish this empty room so it looks complete and lived-in. Choose a sensible set of furniture and decor for the room\'s size and layout, and place it naturally. Do not change anything else. Keep every wall, the floor, the ceiling, the windows, the doors, the lighting, the wall colors, the floor color, the materials, and the camera perspective exactly as they appear in the original image.';

/** The room every thumbnail starts from (also the home screen's "before"). */
export const THUMBNAIL_SOURCE = 'public/samples/apartment-before.jpg';

/** Where a style's tile photo is served from (public/styles/<id>.jpg). */
export const styleThumbnail = (id) => `/styles/${id}.jpg`;
