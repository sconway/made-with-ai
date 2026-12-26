package app.decorait.android

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.decorait.core.FengShuiModel
import app.decorait.core.FengShuiState
import app.decorait.core.RedesignModel
import app.decorait.core.RedesignState
import app.decorait.core.design.FengElementRow
import app.decorait.core.design.FengShuiReport
import app.decorait.core.design.FengSuggestion
import app.decorait.core.design.ScoreBand
import app.decorait.core.design.Tokens as T

private val ScoreBand.color get() = Color(when (this) { ScoreBand.GOOD -> T.statusSuccess; ScoreBand.FAIR -> T.statusWarning; ScoreBand.POOR -> T.statusError })
private val ScoreBand.background get() = Color(when (this) { ScoreBand.GOOD -> T.statusSuccessBg; ScoreBand.FAIR -> T.statusWarningBg; ScoreBand.POOR -> T.statusErrorBg })
private fun icon(element: String) = when (element) { "wood" -> R.drawable.ic_wood; "fire" -> R.drawable.ic_fire; "earth" -> R.drawable.ic_earth; "metal" -> R.drawable.ic_metal; else -> R.drawable.ic_water }

/** The feng shui report on a picture, and what can be made from it. */
@Composable
fun FengShuiSheet(state: FengShuiState, feng: FengShuiModel, room: RedesignState, redesign: RedesignModel, premiumLeft: Int, onSignIn: () -> Unit) = Sheet(feng::close) {
    Column {
        Text("Feng shui", Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
        Text(state.subject, color = Color(T.textSecondary))
    }
    if (state.loading) Column(
        Modifier.fillMaxWidth().padding(vertical = T.space6.dp).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        Arrangement.spacedBy(T.space3.dp), Alignment.CenterHorizontally,
    ) {
        CircularProgressIndicator()
        Text("Analyzing your room…", style = MaterialTheme.typography.titleMedium)
        Text("This usually takes 5–10 seconds.", color = Color(T.textSecondary))
    }
    Problem(state.error)
    if (state.needsSignIn) Wide("Sign in", onClick = onSignIn)
    else if (state.error != null) Wide("Try again", onClick = feng::ask)
    val report = state.report ?: return@Sheet
    state.photo?.let { Picture(it, "Your room", Modifier.fillMaxWidth().aspectRatio(16f / 9).clip(MaterialTheme.shapes.medium)) }
    Report(report, state.appliesEach, !room.busy, feng::apply)
    val all = state.applyAllLabel
    if (all != null || (state.appliesEach && report.suggestions.any { it.canApply })) Premium(room.premium, redesign::setPremium, room.signedIn, premiumLeft)
    all?.let { Wide(it, !room.busy, onClick = feng::applyAll) }
    if (!state.appliesEach) Wide("Choose a style instead", primary = false, onClick = feng::close)
}

@Composable
private fun Report(report: FengShuiReport, appliesEach: Boolean, canApply: Boolean, onApply: (String) -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(T.space4.dp), verticalAlignment = Alignment.CenterVertically) {
        Ring(report.score, report.band)
        Text(report.summaryText, Modifier.weight(1f))
    }
    report.measures.forEach { m ->
        Row(
            Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = "${m.label}: ${m.score} out of 10" },
            Arrangement.spacedBy(T.space3.dp), Alignment.CenterVertically,
        ) {
            Text(m.label, Modifier.weight(1f), color = Color(T.textSecondary))
            Meter(m.score, m.band.color, Modifier.weight(1f))
            Text("${m.score}", fontWeight = FontWeight.SemiBold)
        }
    }
    if (report.suggestions.isNotEmpty()) {
        Title("Suggestions")
        report.suggestions.forEach { Suggestion(it, appliesEach, canApply, onApply) }
    }
    report.praise?.let { Text(it) }
    if (report.strengths.isNotEmpty()) {
        Title("What’s working well")
        report.strengths.forEach { Text("• $it") }
    }
    if (report.elementRows.isNotEmpty()) {
        Title("Five elements")
        Text(report.elementsText, color = Color(T.textSecondary))
        report.elementRows.forEach { Element(it) }
    }
}

@Composable
private fun Title(text: String) = Text(text, Modifier.padding(top = T.space3.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge)

@Composable
private fun Ring(score: Int, band: ScoreBand) = Box(
    Modifier.size(76.dp).clearAndSetSemantics { contentDescription = "Feng shui score $score out of 10" }.drawBehind {
        val width = 7.dp.toPx()
        val at = Offset(width / 2, width / 2)
        val around = Size(size.width - width, size.height - width)
        drawArc(Color(T.borderSubtle), 0f, 360f, false, at, around, style = Stroke(width))
        drawArc(band.color, -90f, 36f * score, false, at, around, style = Stroke(width, cap = StrokeCap.Round))
    },
    Alignment.Center,
) {
    // The ring doesn't grow with the phone's text size, so neither does what's in it.
    val density = LocalDensity.current
    Row(verticalAlignment = Alignment.Bottom) {
        Text("$score", color = band.color, fontSize = with(density) { 26.dp.toSp() }, lineHeight = with(density) { 30.dp.toSp() }, fontWeight = FontWeight.SemiBold)
        Text("/10", Modifier.padding(bottom = 3.dp), color = Color(T.textTertiary), fontSize = with(density) { 12.dp.toSp() }, lineHeight = with(density) { 16.dp.toSp() })
    }
}

@Composable
private fun Meter(score: Int, color: Color, modifier: Modifier) =
    Box(modifier.height(6.dp).clip(CircleShape).background(Color(T.borderSubtle))) { Box(Modifier.fillMaxWidth(score / 10f).fillMaxHeight().clip(CircleShape).background(color)) }

@Composable
private fun Label(text: String, band: ScoreBand, description: String) = Text(
    text, Modifier.clip(CircleShape).background(band.background).padding(horizontal = T.space2.dp, vertical = 2.dp).semantics { contentDescription = description },
    color = band.color, style = MaterialTheme.typography.labelMedium,
)

@Composable
private fun Suggestion(s: FengSuggestion, appliesEach: Boolean, enabled: Boolean, onApply: (String) -> Unit) = Column(
    Modifier.fillMaxWidth().border(1.dp, Color(T.borderSubtle), MaterialTheme.shapes.medium).padding(T.space3.dp), Arrangement.spacedBy(T.space2.dp),
) {
    Label(s.priorityLabel, s.priorityBand, "${s.priorityLabel} priority")
    Text(s.title, style = MaterialTheme.typography.titleMedium)
    if (s.why.isNotEmpty()) Text(s.why, color = Color(T.textSecondary))
    if (s.principle.isNotEmpty()) Text(s.principle, color = Color(T.textTertiary), style = MaterialTheme.typography.bodyMedium)
    if (s.canApply && !appliesEach) return@Column
    if (s.applied) Text("✓ Applied", Modifier.semantics { contentDescription = "Applied" }, color = Color(T.statusSuccess), style = MaterialTheme.typography.bodyMedium)
    Text(s.where, color = Color(T.textTertiary), style = MaterialTheme.typography.bodyMedium)
    if (s.canApply) Wide(s.applyLabel, enabled, primary = false, description = "${s.applyLabel}: ${s.title}") { onApply(s.id) }
}

@Composable
private fun Element(row: FengElementRow) = Column(Modifier.fillMaxWidth().padding(vertical = T.space1.dp), Arrangement.spacedBy(T.space2.dp)) {
    val e = row.element
    Row(
        Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = "${row.label}: ${e.levelLabel}, ${e.score} out of 10" },
        Arrangement.spacedBy(T.space3.dp), Alignment.CenterVertically,
    ) {
        Box(Modifier.size(32.dp).clip(CircleShape).background(Color(row.background)), Alignment.Center) { Icon(painterResource(icon(row.id)), null, Modifier.size(18.dp), tint = Color(row.color)) }
        Text(row.label, style = MaterialTheme.typography.titleMedium)
        Text(e.levelLabel, Modifier.weight(1f), color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)
        Text("${e.score}/10", fontWeight = FontWeight.SemiBold)
    }
    Meter(e.score, Color(row.color), Modifier.fillMaxWidth())
    if (e.summary.isNotEmpty()) Text(e.summary)
    if (e.present.isNotEmpty()) Text("Present: ${e.presentText}", color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)
    if (e.add.isNotEmpty()) Text("To strengthen: ${e.addText}", color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium)
}
