import DecoraitCore
import SwiftUI

struct AccountView: View {
    let account: AccountStore
    let onPlans: (() -> Void)?
    @State private var email = ""
    @State private var password = ""
    @State private var confirm = ""
    @State private var deleting = false
    @FocusState private var focus: String?

    private var state: AccountState { account.state }
    private var model: AccountModel { account.model }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: T.shared.space3.pt) {
                if state.signedIn { signedIn } else { signedOut }
            }
            .frame(maxWidth: 480, alignment: .leading)
            .padding(T.shared.space4.pt)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .foregroundStyle(Color(token: T.shared.textPrimary))
        .background(Color(token: T.shared.bgPrimary))
        .disabled(state.busy)
        .onAppear { model.refresh() }
        .onChange(of: state.signedIn) { password = ""; confirm = "" }
        .onChange(of: state.deleted) { if state.deleted { email = "" } }
        .onChange(of: state.error) { _, new in if let new { AccessibilityNotification.Announcement(new).post() } }
        .onChange(of: state.notice) { _, new in if let new { AccessibilityNotification.Announcement(new).post() } }
    }

    @ViewBuilder private var signedIn: some View {
        title("Your account")
        Text(state.email ?? "").font(.headline)
        if let balance = state.balance { Text(balance).foregroundStyle(Color(token: T.shared.textSecondary)) }
        messages
        if let onPlans { Button("Plans and pricing", action: onPlans).buttonStyle(WideButton()) }
        Button("Sign out") { model.signOut() }.buttonStyle(WideButton(primary: false))
        Button("Delete account") { deleting = true }
            .foregroundStyle(Color(token: T.shared.statusError))
            .frame(maxWidth: .infinity, minHeight: 44)
            .alert("Delete your account?", isPresented: $deleting) {
                Button("Delete account", role: .destructive) { model.deleteAccount() }
                Button("Cancel", role: .cancel) {}
            } message: { Text(model.deleteWarning) }
    }

    @ViewBuilder private var signedOut: some View {
        switch state.step {
        case .checkEmail:
            title("Check your email")
            messages
            Button("Sign in") { model.show(step: .signIn) }.buttonStyle(WideButton())
            Button("Resend verification email") { model.resendConfirmation() }.buttonStyle(WideButton(primary: false))
        case .alreadyRegistered:
            title("Account already exists")
            messages
            Button("Sign in") { model.show(step: .signIn) }.buttonStyle(WideButton())
            Button("Email me a sign-in link") { model.emailSignInLink() }.buttonStyle(WideButton(primary: false))
        default:
            form(signUp: state.step == .signUp)
        }
    }

    @ViewBuilder private func form(signUp: Bool) -> some View {
        // Said first: they've just come from deleting their account.
        if state.deleted {
            messages
            ForEach(state.stillBilled, id: \.url) { store in
                if let url = URL(string: store.url) { Link("Cancel in \(store.name)", destination: url).buttonStyle(WideButton()) }
            }
        }
        title(signUp ? "Create account" : "Sign in")
        Text(signUp ? "Your account will work on decorait.app too." : "Use the same account as on decorait.app.").foregroundStyle(Color(token: T.shared.textSecondary))
        ForEach(state.providers, id: \.self) { provider in
            Button("Continue with \(provider.capitalized)") { model.continueWith(provider: provider) }.buttonStyle(WideButton(primary: false))
        }
        field("Email", next: "Password") {
            TextField("Email", text: $email, prompt: Text("you@example.com"))
                .keyboardType(.emailAddress)
                .textContentType(.username)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
        }
        field("Password", next: signUp ? "Confirm password" : nil) { SecureField("Password", text: $password).textContentType(signUp ? .newPassword : .password) }
        if signUp {
            field("Confirm password") { SecureField("Confirm password", text: $confirm).textContentType(.newPassword) }
        }
        if !state.deleted { messages }
        if state.canResend {
            Button("Resend verification email") { model.resendConfirmation() }.buttonStyle(WideButton(primary: false))
        }
        Button(state.busy ? "One moment…" : signUp ? "Create account" : "Sign in") { submit(signUp) }.buttonStyle(WideButton())
        Button(signUp ? "Have an account? Sign in" : "New here? Create an account") {
            confirm = ""
            model.show(step: signUp ? .signIn : .signUp)
        }
        .foregroundStyle(Color(token: T.shared.accentPrimary))
        .frame(maxWidth: .infinity, minHeight: 44)
    }

    private func submit(_ signUp: Bool) {
        if signUp { model.signUp(email: email, password: password, confirm: confirm) } else { model.signIn(email: email, password: password) }
    }

    private func field(_ label: String, next: String? = nil, @ViewBuilder input: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: T.shared.space1.pt) {
            Text(label).font(.subheadline.weight(.medium)).accessibilityHidden(true)
            input()
                .focused($focus, equals: label)
                .submitLabel(next == nil ? .go : .next)
                .onSubmit { if let next { focus = next } else { submit(state.step == .signUp) } }
                .padding(.horizontal, T.shared.space3.pt)
                .frame(minHeight: 48)
                .background(.white, in: RoundedRectangle(cornerRadius: T.shared.radiusMd.pt))
                .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).stroke(Color(token: T.shared.borderStrong)) }
        }
    }

    @ViewBuilder private var messages: some View {
        if let error = state.error { Text(error).foregroundStyle(Color(token: T.shared.statusError)) }
        if let notice = state.notice { Text(notice) }
    }

    private func title(_ text: String) -> some View {
        Text(text).font(.system(.title, design: .serif)).padding(.vertical, T.shared.space2.pt).accessibilityAddTraits(.isHeader)
    }
}
