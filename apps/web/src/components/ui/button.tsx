import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/**
 * Desktop buttons: 32px (md) or 28px (sm) tall, square corners, 1px rules. Primary is ink; accent
 * (duck yellow) is kept for the one action a screen exists for.
 */
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent-rule disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-3.5 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-ink text-white hover:bg-stone-800",
        accent: "bg-accent text-[#1c1b18] hover:bg-duck-300 dark:hover:bg-duck-500",
        outline: "border border-field bg-surface text-fg hover:bg-hover",
        ghost: "text-fg-2 hover:bg-hover hover:text-fg",
        danger: "bg-bad text-white hover:opacity-90 dark:text-[#1c1b18]",
        link: "px-0 text-fg underline underline-offset-2 hover:text-fg-3",
      },
      size: {
        sm: "h-7 px-2.5 text-xs",
        md: "h-8 px-3.5 text-[13px]",
        icon: "size-7 text-xs",
      },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean };

export function Button({ className, variant, size, asChild, ...props }: ButtonProps) {
  const Comp = asChild ? Slot : "button";
  return <Comp className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
