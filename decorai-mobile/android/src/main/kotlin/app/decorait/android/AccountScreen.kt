package app.decorait.android

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedSecureTextField
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import app.decorait.core.AccountModel
import app.decorait.core.AccountState
import app.decorait.core.SignInStep
import app.decorait.core.design.Tokens as T

@Composable
fun AccountScreen(state: AccountState, account: AccountModel, onPlans: (() -> Unit)?, onOpen: (String) -> Unit) = Column(
    Modifier.verticalScroll(rememberScrollState()).imePadding().padding(T.space4.dp).widthIn(max = 480.dp),
    verticalArrangement = Arrangement.spacedBy(T.space3.dp),
) {
    if (state.signedIn) {
        Title("Your account")
        Text(state.email.orEmpty(), style = MaterialTheme.typography.titleMedium)
        state.balance?.let { Text(it, color = Color(T.textSecondary)) }
        Messages(state)
        onPlans?.let { Wide("Plans and pricing", !state.busy, onClick = it) }
        Wide("Sign out", !state.busy, primary = false, onClick = account::signOut)
        DeleteAccount(state, account)
        return@Column
    }
    when (state.step) {
        SignInStep.SIGN_IN, SignInStep.SIGN_UP -> SignInForm(state, account, onOpen)
        SignInStep.CHECK_EMAIL -> {
            Title("Check your email")
            Messages(state)
            Wide("Sign in", !state.busy) { account.show(SignInStep.SIGN_IN) }
            Wide("Resend verification email", !state.busy, primary = false, onClick = account::resendConfirmation)
        }
        SignInStep.ALREADY_REGISTERED -> {
            Title("Account already exists")
            Messages(state)
            Wide("Sign in", !state.busy) { account.show(SignInStep.SIGN_IN) }
            Wide("Email me a sign-in link", !state.busy, primary = false, onClick = account::emailSignInLink)
        }
    }
}

@Composable
private fun DeleteAccount(state: AccountState, account: AccountModel) {
    var asking by rememberSaveable { mutableStateOf(false) }
    val red = ButtonDefaults.textButtonColors(contentColor = Color(T.statusError))
    TextButton({ asking = true }, Modifier.fillMaxWidth().heightIn(min = 48.dp), !state.busy, colors = red) { Text("Delete account") }
    if (asking) AlertDialog(
        { asking = false },
        title = { Text("Delete your account?") },
        text = { Text(account.deleteWarning, Modifier.verticalScroll(rememberScrollState())) },
        confirmButton = { TextButton({ asking = false; account.deleteAccount() }, colors = red) { Text("Delete account") } },
        dismissButton = { TextButton({ asking = false }) { Text("Cancel") } },
    )
}

@Composable
private fun SignInForm(state: AccountState, account: AccountModel, onOpen: (String) -> Unit) {
    val signUp = state.step == SignInStep.SIGN_UP
    var email by rememberSaveable { mutableStateOf("") }
    // Not saved with the screen: passwords stay out of the system's saved state.
    val password = remember { TextFieldState() }
    val confirm = remember(signUp) { TextFieldState() }
    val submit = { if (signUp) account.signUp(email, password.text.toString(), confirm.text.toString()) else account.signIn(email, password.text.toString()) }

    // Said first: they've just come from deleting their account.
    if (state.deleted) {
        Messages(state)
        state.stillBilled.forEach { Wide("Cancel in ${it.name}") { onOpen(it.url) } }
    }
    Title(if (signUp) "Create account" else "Sign in")
    Text(if (signUp) "Your account will work on decorait.app too." else "Use the same account as on decorait.app.", color = Color(T.textSecondary))
    state.providers.forEach { provider ->
        Wide("Continue with ${provider.replaceFirstChar(Char::uppercase)}", !state.busy, primary = false) { account.continueWith(provider) }
    }
    OutlinedTextField(
        email, { email = it }, Modifier.fillMaxWidth().semantics { contentType = ContentType.Username + ContentType.EmailAddress },
        label = { Text("Email") }, singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
    )
    Password("Password", password, last = !signUp, new = signUp, onDone = submit)
    if (signUp) Password("Confirm password", confirm, last = true, new = true, onDone = submit)
    if (!state.deleted) Messages(state)
    if (state.canResend) Wide("Resend verification email", !state.busy, primary = false, onClick = account::resendConfirmation)
    Wide(if (state.busy) "One moment…" else if (signUp) "Create account" else "Sign in", !state.busy, onClick = submit)
    TextButton({ account.show(if (signUp) SignInStep.SIGN_IN else SignInStep.SIGN_UP) }, Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
        Text(if (signUp) "Have an account? Sign in" else "New here? Create an account")
    }
}

@Composable
private fun Password(label: String, value: TextFieldState, last: Boolean, new: Boolean, onDone: () -> Unit) = OutlinedSecureTextField(
    value, Modifier.fillMaxWidth().semantics { contentType = if (new) ContentType.NewPassword else ContentType.Password },
    label = { Text(label) },
    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = if (last) ImeAction.Go else ImeAction.Next),
    onKeyboardAction = { next -> if (last) onDone() else next() },
)

@Composable
private fun Title(text: String) = Text(text, Modifier.padding(vertical = T.space2.dp).semantics { heading() }, style = MaterialTheme.typography.headlineSmall)

@Composable
private fun Messages(state: AccountState) {
    state.error?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Assertive }, color = Color(T.statusError)) }
    state.notice?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
}

@Composable
fun Wide(text: String, enabled: Boolean = true, primary: Boolean = true, /** For a screen reader, if it should hear more. */ description: String? = null, onClick: () -> Unit) {
    val modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).then(if (description == null) Modifier else Modifier.clearAndSetSemantics { contentDescription = description; role = Role.Button; if (enabled) onClick { onClick(); true } else disabled() })
    val shape = MaterialTheme.shapes.medium
    if (primary) Button(onClick, modifier, enabled, shape) { Text(text) } else OutlinedButton(onClick, modifier, enabled, shape) { Text(text) }
}
