import type { ReactNode } from "react";
import logo from "@/logo.svg";

/** A page outside the desktop window: logo, title and one panel. */
export function AuthCard({
  title,
  sub,
  children,
  below,
}: {
  title: string;
  sub?: ReactNode;
  children: ReactNode;
  below?: ReactNode;
}) {
  return (
    <div className="flex min-h-full items-center justify-center bg-canvas px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <img src={logo} alt="" className="mb-4 size-12" />
          <h1 className="text-2xl font-semibold">{title}</h1>
          {sub && <p className="mt-1 text-[13px] text-fg-3">{sub}</p>}
        </div>
        <div className="border border-line bg-surface px-6 py-[22px]">{children}</div>
        {below && <div className="mt-3.5 flex justify-center">{below}</div>}
      </div>
    </div>
  );
}
