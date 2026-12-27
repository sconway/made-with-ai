package app.decorait.android

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.decorait.core.DesignDetails
import app.decorait.core.KeptItem
import app.decorait.core.LibraryModel
import app.decorait.core.LibraryState
import app.decorait.core.LibraryTab
import app.decorait.core.RedesignState
import app.decorait.core.design.Tokens as T

@Composable
fun LibraryScreen(state: LibraryState, library: LibraryModel, room: RedesignState, onSignIn: () -> Unit, onNew: () -> Unit, onKeepMore: (() -> Unit)?) {
    LaunchedEffect(state.signedIn) { library.refresh() }
    var opening by remember { mutableStateOf<KeptItem?>(null) }
    var deleting by remember { mutableStateOf<KeptItem?>(null) }

    val list = rememberLazyGridState()
    fun open(item: KeptItem) { if (room.unsaved == 0) library.open(item.id) else opening = item }

    val details = state.details
    if (details != null) Details(details, state, library, { open(details.item) }, { deleting = details.item })
    else LazyVerticalGrid(
        GridCells.Adaptive(150.dp), Modifier.fillMaxSize().imePadding(), list, PaddingValues(T.space4.dp),
        verticalArrangement = Arrangement.spacedBy(T.space3.dp), horizontalArrangement = Arrangement.spacedBy(T.space3.dp),
    ) {
        item(span = { GridItemSpan(maxLineSpan) }) {
            Column(verticalArrangement = Arrangement.spacedBy(T.space2.dp)) {
                Text("Your library", Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
                if (state.signedIn) {
                    if (state.roomsEnabled) Row(horizontalArrangement = Arrangement.spacedBy(T.space2.dp)) {
                        LibraryTab.entries.forEach { FilterChip(state.tab == it, { library.show(it) }, { Text(it.label) }) }
                    }
                    state.status?.let { Text(it, color = Color(T.textSecondary), style = MaterialTheme.typography.bodyMedium) }
                    if (state.status != null) onKeepMore?.let { TextButton(it) { Text("Keep more") } }
                    if (state.offersSearch) Search(state, library)
                    Problem(state.error)
                }
            }
        }
        if (state.items.isEmpty()) item(span = { GridItemSpan(maxLineSpan) }) {
            if (state.loading) Busy() else Empty(state, library, onSignIn, onNew)
        }
        itemsIndexed(state.items, key = { _, item -> item.id }) { i, item ->
            if (i >= state.items.size - 6) LaunchedEffect(state.items.size) { library.loadMore() }
            Card(item, state, library, { if (state.tab == LibraryTab.DESIGNS) library.look(item.id) else open(item) }, { deleting = item })
        }
        if (state.loading && state.items.isNotEmpty() && state.hasMore) item(span = { GridItemSpan(maxLineSpan) }) { Busy() }
    }

    opening?.let { item ->
        AlertDialog(
            onDismissRequest = { opening = null }, title = { Text("Open “${item.name}”?") }, text = { Text(room.unsavedWarning) },
            confirmButton = { TextButton({ opening = null; library.open(item.id) }) { Text("Open") } },
            dismissButton = { TextButton({ opening = null }) { Text("Cancel") } },
        )
    }
    deleting?.let { item ->
        AlertDialog(
            onDismissRequest = { deleting = null }, title = { Text("Delete “${item.name}”?") }, text = { Text(state.deleteWarning) },
            confirmButton = { TextButton({ deleting = null; library.delete(item.id) }) { Text("Delete", color = Color(T.statusError)) } },
            dismissButton = { TextButton({ deleting = null }) { Text("Cancel") } },
        )
    }
}

/** A design up close: what it is and how it was made, before it's opened. */
@Composable
private fun Details(details: DesignDetails, state: LibraryState, library: LibraryModel, onOpen: () -> Unit, onDelete: () -> Unit) {
    BackHandler { library.closeDetails() }
    val item = details.item
    val path by produceState<String?>(null, item.picture) { item.picture?.let { value = library.picture(it) } }
    val opening = state.openingId != null
    Page {
        TextButton({ library.closeDetails() }) { Text("← All designs", Modifier.semantics { contentDescription = "All designs" }) }
        WholePicture(path, item.name, Modifier.clip(MaterialTheme.shapes.large))
        Text(item.name, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
        Problem(state.error)
        Row(horizontalArrangement = Arrangement.spacedBy(T.space3.dp)) {
            Box(Modifier.weight(2f)) { Wide(if (opening) "Opening…" else "Open in results", !opening, onClick = onOpen) }
            Box(Modifier.weight(1f)) { Wide("Delete", !opening, primary = false, onClick = onDelete) }
        }
        Column {
            details.rows.forEach { row ->
                HorizontalDivider(color = Color(T.borderSubtle))
                Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { }.padding(vertical = T.space3.dp), Arrangement.spacedBy(T.space4.dp)) {
                    Text(row.label, color = Color(T.textSecondary))
                    Text(row.value, Modifier.weight(1f), textAlign = TextAlign.End)
                }
            }
            details.prompt?.let {
                HorizontalDivider(color = Color(T.borderSubtle))
                Text("Prompt", Modifier.padding(top = T.space3.dp, bottom = T.space1.dp).semantics { heading() }, color = Color(T.textSecondary))
                Text(it)
            }
        }
    }
}

@Composable
private fun Search(state: LibraryState, library: LibraryModel) {
    var text by rememberSaveable { mutableStateOf(state.query) }
    LaunchedEffect(state.query) { if (state.query.isEmpty()) text = "" }
    OutlinedTextField(text, { text = it; library.search(it) }, Modifier.fillMaxWidth(), label = { Text("Search ${state.tab.label.lowercase()}") }, singleLine = true)
}

@Composable
private fun Busy() = Box(Modifier.fillMaxWidth().padding(T.space6.dp), Alignment.Center) { CircularProgressIndicator() }

@Composable
private fun Empty(state: LibraryState, library: LibraryModel, onSignIn: () -> Unit, onNew: () -> Unit) = Column(
    Modifier.fillMaxWidth().padding(vertical = T.space6.dp), Arrangement.spacedBy(T.space3.dp), Alignment.CenterHorizontally,
) {
    Text(state.emptyTitle, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
    Text(state.emptyText, color = Color(T.textSecondary), textAlign = TextAlign.Center)
    when {
        !state.signedIn -> Wide("Sign in", onClick = onSignIn)
        state.failed -> Wide("Try again", onClick = library::refresh)
        state.query.isNotBlank() -> Wide("Clear search", primary = false) { library.search("") }
        else -> Wide("Redesign a room", onClick = onNew)
    }
}

@Composable
private fun Card(item: KeptItem, state: LibraryState, library: LibraryModel, onOpen: () -> Unit, onDelete: () -> Unit) {
    val shape = MaterialTheme.shapes.medium
    val path by produceState<String?>(null, item.picture) { item.picture?.let { value = library.picture(it) } }
    var menu by remember { mutableStateOf(false) }
    Column(
        Modifier.clip(shape).background(Color(T.bgSecondary)).border(1.dp, Color(T.borderSubtle), shape)
            .clickable(state.openingId == null, onClickLabel = if (state.tab == LibraryTab.DESIGNS) "View details" else "Open", role = Role.Button, onClick = onOpen),
    ) {
        Box(Modifier.fillMaxWidth().aspectRatio(4f / 3).background(Color(T.bgTertiary)), Alignment.Center) {
            Picture(path, null, Modifier.fillMaxSize(), 640)
            if (state.openingId == item.id) Box(Modifier.fillMaxSize().background(Color(T.surfaceOverlay)), Alignment.Center) { CircularProgressIndicator(color = Color.White) }
        }
        Row(Modifier.padding(start = T.space3.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).padding(vertical = T.space2.dp)) {
                Text(item.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
                Text(item.line, color = Color(T.textSecondary), maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
            }
            Box {
                IconButton({ menu = true }, Modifier.size(48.dp).semantics { contentDescription = "More for ${item.name}" }) { Text("⋮") }
                DropdownMenu(menu, { menu = false }) { DropdownMenuItem({ Text("Delete") }, { menu = false; onDelete() }) }
            }
        }
    }
}
