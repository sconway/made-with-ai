package app.decorait.core.plan.read

// What layers, words and blocks are called, in the languages drawings come in.

private fun any(words: String) = Regex(words, RegexOption.IGNORE_CASE)

private val IGNORED = any("(dim|anno|text|txt|hatch|patt|grid|title|border|frame|viewport|vport|defpoints|note|tag|symb|axis|north|keynote|revision|iden|elev|sect|detail|insul|leader|centre|center)")
private val IGNORED_CODES = any("(^|[-_ ])(cen|hat|hid|fin|tit|lead|ele\\d*|sym|tex|pat)([-_ \\d]|$)")
private val DOORS = any("(door|t[uü]e?r\\b|porte|puerta|(^|[-_ ])dr([-_ ]|$)|문)")
private val WINDOWS = any("(window|glaz|fenster|fen[eê]tre|ventana|(^|[-_ ])win([-_ ]|$)|창)")
private val WALLS = any("(wall|wand|\\bmur|partition|concrete|(^|[-_ ])conc?([-_ ]|$)|벽)")
private val FURNISHINGS = any("(furn|fixt|equip|appl|plumb|casework|millwork|^i-|^f-|sanit|kitchen|bath)")
private val ROOMS = any("(room|space|area|name)")

internal fun roleOf(layer: String?): Role {
    val n = layer.orEmpty().lowercase()
    return when {
        n.isEmpty() || n == "0" -> Role.NONE
        n has IGNORED || n has IGNORED_CODES -> Role.IGNORE
        n has DOORS -> Role.DOOR
        n has WINDOWS -> Role.WINDOW
        n has WALLS -> Role.WALL
        n has FURNISHINGS -> Role.FURNITURE
        n has ROOMS -> Role.ROOM
        else -> Role.OTHER
    }
}

internal infix fun String.has(r: Regex) = r.containsMatchIn(this)

// ── Measurements and room names ─────────────────────────────────────────────

private val FEET_INCHES = Regex("^(\\d+(?:\\.\\d+)?)\\s*'\\s*-?\\s*(?:(\\d+(?:\\.\\d+)?)(?:\\s+(\\d+)/(\\d+))?\\s*\"?)?$")
private val INCHES = any("^(\\d+(?:\\.\\d+)?)\\s*(?:\"|in)$")
private val METRIC = any("^(\\d+(?:[.,]\\d+)?)\\s*(mm|cm|m)$")

internal fun String.plainQuotes() = replace(Regex("[‘’′]"), "'").replace(Regex("[“”″]"), "\"")

/** 12'-6", 90", 3500mm; null when it isn't a measurement. */
internal fun feetIn(words: String): Double? {
    val s = words.trim().plainQuotes()
    if (s.isEmpty() || s.length > 16) return null
    FEET_INCHES.find(s)?.groupValues?.let { g ->
        var inches = g[2].toDoubleOrNull() ?: 0.0
        if (g[3].isNotEmpty() && g[4].isNotEmpty()) inches += g[3].toDouble() / g[4].toDouble()
        return g[1].toDouble() + inches / 12
    }
    INCHES.find(s)?.let { return it.groupValues[1].toDouble() / 12 }
    METRIC.find(s)?.groupValues?.let { g ->
        val v = g[1].replace(',', '.').toDouble()
        return when (g[2].lowercase()) { "mm" -> v / 304.8; "cm" -> v / 30.48; else -> v * 3.28084 }
    }
    return null
}

private val FEET_ANYWHERE = any("\\d+(?:\\.\\d+)?\\s*(?:'|’|ft|feet)")
private val NUMBERS = Regex("^[\\d\\s.,x×X/\\-+'\"°%:#()]+$")
private val AN_AREA = any("^\\d+(\\.\\d+)?\\s*(mm|cm|m|m2|m²|sf|sq\\.?\\s*ft\\.?)$")
private val ARROW = any("^(up|dn|down)$")
private val LEVEL = Regex("^[A-Z](\\.[A-Z])+\\.?$")
private val TAG = Regex("^[A-Z]{2}$")
private val NOT_NAMES = Regex("[()Ø∅%:@=/\\[\\]]")
private val MATERIAL = any("\\b[A-Z]?\\d+(\\.\\d+)?\\s*(mm|cm|ply|t)\\b")
private val SPEC = Regex("^[A-Z]\\d{1,3}\\s|^[-+]")
private val SHEET = any("scale|drawn|sheet|date|project|revision|copyright|©|www\\.|http|\\.com|n\\.?t\\.?s\\.?|not to scale")

internal fun namesRoom(words: String): Boolean {
    val s = words.trim()
    if (s.length !in 2..32 || s.count { it.isLetter() } < 2) return false
    if (s has ARROW || s has LEVEL || s has TAG && s != "WC" || s has NOT_NAMES) return false
    if (s.any { it in '0'..'9' } && s.length > 14) return false
    return !(s has MATERIAL || s has SPEC || s has FEET_ANYWHERE || s has NUMBERS || s has AN_AREA || s has SHEET)
}

private val BARE_NUMBERS = Regex("^[\\d\\s.,'\"’”x×\\-+/:%Ø∅]+$")
private val A_LENGTH = any("^\\d+(\\.\\d+)?\\s*(mm|cm|m)$")

/** Plainly a measurement or a number. */
internal fun justNumbers(words: String) = words.trim().let { it has BARE_NUMBERS || it has A_LENGTH }

// ── Furniture ───────────────────────────────────────────────────────────────

/** Fixtures come first: a "double sink" isn't a double bed. */
private val FURNITURE = listOf(
    "baignoire|badewanne|bañera|욕조" to "bathtub", "lavabo|waschbecken|세면" to "sink-bath",
    "[ée]vier|sp[uü]le|fregadero|싱크" to "sink-kitchen", "cuisini[eè]re|herd|cocina|가스레인지" to "stove", "sink" to "sink-kitchen",
    "king" to "king-bed", "queen|double\\s*bed|grand lit|lit double" to "queen-bed", "twin|single\\s*bed|lit simple" to "twin-bed", "bed|\\blit\\b|bett|cama|침대" to "queen-bed",
    "canap|sof[aá]|소파" to "sofa", "frig|k[uü]hlschrank|nevera|냉장고" to "fridge", "lamp|lampe|l[aá]mpara|light|luminaire" to "light-fixture", "toilet|wc|inodoro|변기" to "toilet", "salle [àa] manger|esstisch" to "dining-table",
    "night\\s*stand|bedside" to "nightstand", "dresser|chest" to "dresser", "wardrobe|armoire" to "wardrobe",
    "sofa|couch|settee|sectional" to "sofa", "arm\\s*chair|lounge|recliner" to "armchair", "coffee|cocktail" to "coffee-table",
    "dining.*(table|tbl)|(table|tbl).*dining" to "dining-table", "dining.*chair|chair.*dining" to "dining-chair", "office.*chair|task.*chair" to "office-chair",
    "desk|workstation" to "desk", "chair" to "dining-chair", "table|tbl" to "dining-table",
    "water\\s*closet|\\bw\\.c\\." to "toilet", "tub|bath(?!room)" to "bathtub", "shower" to "shower", "lav|vanity|basin|wash" to "sink-bath",
    "fridge|refrig|\\bref\\b" to "fridge", "range|stove|oven|cooktop|hob" to "stove", "dish\\s*wash|\\bdw\\b" to "dishwasher",
    "buffet|sideboard|credenza" to "buffet", "book\\s*(shelf|case)|shelv" to "bookshelf", "\\btv\\b|media|entertainment" to "tv-stand",
    "file|filing" to "filing-cabinet", "plant" to "floor-plant", "counter" to "counter",
).map { (words, id) -> any(words) to id }
private val NOT_FURNITURE = any("door|window|win\\b|glaz|dim|tag|north|title|grid")

/** The piece in the catalog that a block with this name is. */
internal fun furnitureNamed(name: String): String? = if (name has NOT_FURNITURE) null else FURNITURE.firstOrNull { name has it.first }?.second

internal val DOOR_BLOCK = any("door|porte|t[uü]r|문")
internal val WINDOW_BLOCK = any("window|wind|fen[eê]tre|fenster|창")
internal val STAIR_BLOCK = any("stair|escalier|treppe|계단")
internal val STAIR_LAYER = any("stair|계단")
internal val PATTERN = any("hatch|patt|hat\\b")
internal val DIMENSION = any("dim")
