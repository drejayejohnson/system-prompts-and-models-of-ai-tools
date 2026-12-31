"use client";

import { Suspense } from "react";
import { signIn } from "next-auth/react";
import { useSearchParams } from "next/navigation";

function LoginCard() {
  const error = useSearchParams().get("error");
  return (
    <div className="w-full max-w-sm rounded-2xl bg-white border border-warm-100 shadow-sm p-8 text-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icons/icon-192.png" alt="" className="w-16 h-16 mx-auto rounded-2xl" />
      <h1 className="mt-4 text-xl font-semibold text-warm-900">Personal Assistant</h1>
      <p className="mt-1 text-sm text-warm-500">Sign in to continue</p>
      {error && (
        <p className="mt-4 text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">
          {error === "AccessDenied"
            ? "This Google account is not allowed to use this assistant."
            : "Sign-in failed. Please try again."}
        </p>
      )}
      <button
        onClick={() => signIn("google", { callbackUrl: "/" })}
        className="mt-6 w-full py-2.5 rounded-xl bg-coral-500 hover:bg-coral-600 text-white text-sm font-medium transition-colors"
      >
        Continue with Google
      </button>
    </div>
  );
}

export default function LoginPage() {
  return (
    <div className="flex items-center justify-center h-full px-4">
      <Suspense>
        <LoginCard />
      </Suspense>
    </div>
  );
}
