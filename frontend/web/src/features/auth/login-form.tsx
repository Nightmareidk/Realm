"use client";

import type { AuthResult, BanNotice } from "@realm/contracts";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { FormNotice, focusFirstError, SubmitButton, TextField } from "@/components/form";
import { pill, textLink } from "@/components/pill";
import { ApiError, api } from "@/lib/api";
import { DEMO } from "@/lib/public-config";
import { BanPanel } from "./ban-panel";
import { waitFor } from "./wait";

type Errors = { login?: string; emailCode?: string; code?: string };

/** Seconds before another code can be asked for. */
const RESEND_WAIT = 30;

/**
 * Sign in with a 4-digit code emailed to you: the only way in for now (passwords are
 * hidden or not by PASSWORDS_ON). Two-step sign-in asks for the app's code too.
 */
export function LoginForm({ next }: { next: string }) {
  const [login, setLogin] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [wait, setWait] = useState(0);
  const [errors, setErrors] = useState<Errors>({});
  const [notice, setNotice] = useState<ReactNode>("");
  const [pending, setPending] = useState(false);
  const [demoPending, setDemoPending] = useState(false);
  const [ban, setBan] = useState<BanNotice | null>(null);
  // Two-step sign-in: asked for once the password is right.
  const [askCode, setAskCode] = useState(false);
  const [welcome, setWelcome] = useState("");
  const [code, setCode] = useState("");
  const codeRef = useRef<HTMLInputElement>(null);
  const loginRef = useRef<HTMLInputElement>(null);
  const emailCodeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const sendCode = async () => {
    if (!login.trim()) {
      setErrors({ login: "Enter your email or username." });
      loginRef.current?.focus();
      return;
    }
    if (sending || demoPending || wait > 0) return;
    setSending(true);
    setErrors({});
    setNotice("");
    try {
      await api("/auth/login/code/send", { body: { login: login.trim() } });
      setCodeSent(true);
      setEmailCode("");
      setWait(RESEND_WAIT);
      setTimeout(() => emailCodeRef.current?.focus(), 0);
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : "Couldn't send the code. Try again.");
    } finally {
      setSending(false);
    }
  };

  /** Demo: signs in with the review account, with no code to type, and opens Home. */
  const demo = async () => {
    if (!DEMO || demoPending || pending || sending) return;
    setDemoPending(true);
    setErrors({});
    setNotice("");
    try {
      await api<AuthResult>("/auth/login/code", { body: DEMO });
      window.location.replace("/home");
    } catch (err) {
      setDemoPending(false);
      if (err instanceof ApiError && err.code === "RATE_LIMITED") {
        setNotice(<>The demo is busy. {waitFor(err.retryAfter)}.</>);
        return;
      }
      setNotice("The demo account isn't available right now. Try again later.");
    }
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || sending || demoPending) return;
    if (!codeSent) {
      await sendCode();
      return;
    }
    setNotice("");
    const found: Errors = {};
    if (!login.trim()) found.login = "Enter your email or username.";
    if (!/^\d{4}$/.test(emailCode)) found.emailCode = "Enter the 4-digit code.";
    if (askCode && !code.trim()) found.code = "Enter the code from your app.";
    setErrors(found);
    if (found.code) {
      codeRef.current?.focus();
      return;
    }
    if (found.login || found.emailCode) {
      focusFirstError(found, [
        ["login", loginRef],
        ["emailCode", emailCodeRef],
      ]);
      return;
    }

    setPending(true);
    try {
      const result = await api<AuthResult>("/auth/login/code", {
        body: { login: login.trim(), emailCode, ...(askCode ? { code: code.trim() } : {}) },
      });
      if (result.welcomeBack) {
        setWelcome(
          result.welcomeBack === "deletion_cancelled"
            ? "Welcome back. Your account won't be deleted, and everything is as you left it."
            : "Welcome back. Your profile is visible again.",
        );
        await new Promise((r) => setTimeout(r, 1800));
      }
      // A full load into the app: nothing cached from before signing in carries over.
      window.location.replace(next);
    } catch (err) {
      setPending(false);
      if (!(err instanceof ApiError)) {
        setNotice("Something went wrong. Try again.");
        return;
      }
      if (err.code === "MFA_REQUIRED") {
        setAskCode(true);
        setTimeout(() => codeRef.current?.focus(), 0);
        return;
      }
      if (err.code === "INVALID_CODE" && askCode) {
        setErrors({ code: "That code isn't right. Try the newest one, or a backup code." });
        codeRef.current?.select();
        return;
      }
      if (err.code === "INVALID_CODE" || err.code === "INVALID_CREDENTIALS") {
        setErrors({ emailCode: "That code isn't right or has expired. Send a new one." });
        emailCodeRef.current?.select();
        return;
      }
      if (err.code === "RATE_LIMITED") {
        setNotice(<>Too many tries. {waitFor(err.retryAfter)}.</>);
        return;
      }
      if (err.code === "ACCOUNT_SUSPENDED") {
        const found = (err.details as { ban?: BanNotice } | undefined)?.ban;
        if (found) setBan(found);
        else setNotice(err.message);
        return;
      }
      setNotice(err.message);
    }
  };

  if (ban) {
    return (
      <>
        <BanPanel ban={ban} />
        <p className="mt-5">
          <button
            type="button"
            className={textLink}
            onClick={() => {
              setBan(null);
              setEmailCode("");
              setCodeSent(false);
              setAskCode(false);
              setCode("");
            }}
          >
            Sign in to another account
          </button>
        </p>
      </>
    );
  }

  return (
    <form noValidate onSubmit={onSubmit} className="space-y-5">
      <FormNotice>{notice}</FormNotice>
      <FormNotice tone="success">{welcome}</FormNotice>
      <TextField
        label="Email or username"
        name="login"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        value={login}
        onChange={(e) => {
          setLogin(e.target.value);
          if (errors.login) setErrors((x) => ({ ...x, login: undefined }));
        }}
        error={errors.login}
        inputRef={loginRef}
      />
      {codeSent ? (
        <div>
          <TextField
            label="4-digit code from your email"
            hint="It works once, for 10 minutes. Check spam if it's not there."
            name="emailCode"
            autoComplete="one-time-code"
            inputMode="numeric"
            maxLength={4}
            value={emailCode}
            onChange={(e) => {
              setEmailCode(e.target.value.replace(/\D/g, "").slice(0, 4));
              if (errors.emailCode) setErrors((x) => ({ ...x, emailCode: undefined }));
            }}
            error={errors.emailCode}
            inputRef={emailCodeRef}
          />
          <p className="mt-3 text-[0.95rem]">
            <button
              type="button"
              className={textLink}
              disabled={wait > 0 || sending}
              onClick={() => void sendCode()}
            >
              {wait > 0 ? `Send a new code in ${wait}s` : "Send a new code"}
            </button>
          </p>
        </div>
      ) : (
        <p className="text-[0.95rem] text-fg-soft">
          We'll email you a 4-digit code that signs you in once.
        </p>
      )}
      {askCode && (
        <TextField
          label="Code from your authenticator app"
          hint="Lost your phone? Use one of your backup codes."
          name="code"
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            if (errors.code) setErrors((x) => ({ ...x, code: undefined }));
          }}
          error={errors.code}
          inputRef={codeRef}
        />
      )}
      <SubmitButton
        pending={pending || sending}
        pendingLabel={codeSent ? "Signing in" : "Sending"}
        className="w-full"
      >
        {codeSent ? "Sign in" : "Email me a code"}
      </SubmitButton>
      {DEMO && (
        <button
          type="button"
          className={pill("ghost", "lg", "w-full")}
          aria-disabled={demoPending || undefined}
          onClick={() => void demo()}
        >
          {demoPending ? "Opening the demo" : "Demo"}
        </button>
      )}
    </form>
  );
}
