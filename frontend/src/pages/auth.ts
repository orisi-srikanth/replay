import { brand } from "../components/brand";
import { icon } from "../components/icons";
import { authSwitchHref } from "../utils/routing";

export function authPage(mode: "signin" | "signup"): string {
  const signup = mode === "signup";
  return `<main class="auth-page"><div class="auth-art"><div class="auth-art-glow"></div>${brand(true)}<div class="auth-art-content"><div class="auth-quote-mark">“</div><h2>See your product<br>through their eyes.</h2><p>Understand the moments that shape every customer experience.</p><div class="auth-art-bottom"><div class="auth-dots"><i></i><i></i><i></i></div><span>Brightcone.ai Replay</span></div></div></div><section class="auth-main"><a class="auth-back" href="#/">← Back to home</a><div class="auth-box"><div class="auth-mobile-brand">${brand()}</div><div class="auth-heading"><span class="eyebrow">${signup ? "START YOUR JOURNEY" : "WELCOME BACK"}</span><h1>${signup ? "Create your account" : "Sign in to Brightcone"}</h1><p>${signup ? "Get a clearer view of your customer experience." : "Your next insight is just around the corner."}</p></div><form id="auth-form" novalidate data-mode="${mode}">${signup ? `<label class="field-label" for="full-name">Full name</label><input class="text-input" id="full-name" name="name" autocomplete="name" placeholder="Alex Morgan" required minlength="2" />` : ""}<label class="field-label" for="email">Work email</label><input class="text-input" id="email" name="email" type="email" autocomplete="email" placeholder="you@company.com" required /><label class="field-label" for="password">Password</label><div class="password-wrap"><input class="text-input" id="password" name="password" type="password" autocomplete="${signup ? "new-password" : "current-password"}" placeholder="${signup ? "At least 8 characters" : "Enter your password"}" required minlength="${signup ? "8" : "1"}" /><button class="password-toggle" type="button" data-toggle="password" aria-label="Show password">${icon("eye")}</button></div>${signup ? `<label class="field-label" for="confirm-password">Confirm password</label><div class="password-wrap"><input class="text-input" id="confirm-password" name="confirmPassword" type="password" autocomplete="new-password" placeholder="Re-enter your password" required minlength="8" /><button class="password-toggle" type="button" data-toggle="confirm-password" aria-label="Show confirm password">${icon("eye")}</button></div><label class="check-row terms-row"><input type="checkbox" name="terms" required /><span>I agree to the <a href="#terms" data-static-link>Terms of Service</a> and <a href="#privacy" data-static-link>Privacy Policy</a>.</span></label>` : `<div class="form-options"><label class="check-row"><input type="checkbox" name="remember" /><span>Remember me</span></label><a href="#forgot" data-static-link>Forgot password?</a></div>`}<div class="form-message" role="alert" aria-live="polite"></div><button class="button button-primary auth-submit" type="submit">${signup ? "Create account" : "Sign in"} ${icon("arrow")}</button><p class="auth-switch">${signup ? "Already have an account?" : "New to Brightcone?"} <a href="${authSwitchHref(signup ? "/signin" : "/signup")}">${signup ? "Sign in" : "Create an account"}</a></p></form></div></section></main>`;
}

export function setAuthLoading(
  form: HTMLFormElement,
  mode: "signin" | "signup",
  loading: boolean,
): void {
  const submit = form.querySelector<HTMLButtonElement>(".auth-submit");
  if (!submit) return;
  submit.disabled = loading;
  if (loading) {
    submit.setAttribute("aria-busy", "true");
    submit.innerHTML = `<span class="spinner"></span> ${mode === "signup" ? "Creating account…" : "Signing in…"}`;
  } else {
    submit.removeAttribute("aria-busy");
    submit.innerHTML = `${mode === "signup" ? "Create account" : "Sign in"} ${icon("arrow")}`;
  }
}
