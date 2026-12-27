package app.decorait.core.sell

/** Why the sheet opened (the web app's src/upgrade.js). */
enum class Gate(val id: String) {
    /** A premium design, with no tokens left. */
    PREMIUM("premium"),
    /** A subscriber has used this month's. */
    MONTHLY_LIMIT("monthly-limit"),
    LIBRARY("library"),
    FLOOR_PLAN("floor-plan"),
    /** Nothing in the way, just the options. */
    PLANS("plans"),
}

/** What the sheet says: what they tried to do, what it costs, and what happens next. */
data class GateWords(
    val title: String,
    val blocked: String?,
    val cost: String,
    val next: String?,
    val tokensFirst: Boolean,
    val showTokens: Boolean,
    val showPlan: Boolean,
    val planPoints: List<String>,
) {
    /** Both would do, and one does it better. */
    val recommends get() = showTokens && showPlan && blocked != null

    internal companion object {
        /**
         * @param each the least a token costs, @param plan the plan's price a month: both as the store writes them, null if it hasn't said
         * @param month when the monthly allowance starts again: "1 December"
         */
        fun of(gate: Gate, each: String?, plan: String?, perMonth: Int, keepsFree: Int, keepsPlan: Int, subscriber: Boolean, month: String): GateWords {
            val from = each?.let { " Tokens start at $it each." }.orEmpty()
            val thePlan = if (plan == null) "The plan" else "The plan is $plan a month and"
            val oneEach = "Each premium design uses one token.$from A token is only used when the design comes out."
            val points = listOf(
                "$perMonth premium designs every month",
                "Up to $keepsPlan designs kept in your library",
                "The full floor plan editor: saved layouts, every furniture category, and exports",
            )
            return when (gate) {
                Gate.PREMIUM -> GateWords(
                    "Generate with the premium model",
                    "Premium designs are sharper and follow detailed changes more closely. You don't have any premium designs left.",
                    oneEach, "You’ll come straight back here, with premium switched on.", true, true, !subscriber, points,
                )
                Gate.MONTHLY_LIMIT -> GateWords(
                    "You've used this month's premium designs",
                    "Your plan's $perMonth premium designs start again on $month.",
                    "To keep going before then, a token pack adds premium designs, one token each.$from",
                    "You’ll come straight back here, with premium switched on.", true, true, false, points,
                )
                Gate.LIBRARY -> GateWords(
                    "Keep more of your designs",
                    "Free accounts keep their latest $keepsFree designs, and the oldest makes way for each new one. The monthly plan keeps up to $keepsPlan.",
                    "$thePlan includes $perMonth premium designs.", null, false, false, true, points,
                )
                Gate.FLOOR_PLAN -> GateWords(
                    "Unlock the full floor plan editor",
                    "Saving layouts, the full furniture library and exports come with the monthly plan.",
                    "$thePlan also includes $perMonth premium room designs.",
                    "You’ll come straight back to your floor plan with everything unlocked.", false, false, true, points,
                )
                Gate.PLANS -> GateWords(
                    "Plans and pricing", null,
                    "Standard designs are free, and a free account keeps its latest $keepsFree. Premium designs, a bigger library and the full floor plan editor are paid.",
                    null, subscriber, true, !subscriber, points,
                )
            }
        }
    }
}
