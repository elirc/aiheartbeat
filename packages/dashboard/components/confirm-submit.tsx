"use client";

// A submit button that asks for confirmation first. Used for destructive,
// irreversible decisions (rejecting a proposed action, closing a ticket).
// Without JS it still submits — confirmation is a guard rail, not the gate.

export function ConfirmSubmit({
  message,
  className,
  children,
  name,
  value,
}: {
  message: string;
  className: string;
  children: React.ReactNode;
  name?: string;
  value?: string;
}) {
  return (
    <button
      type="submit"
      name={name}
      value={value}
      className={className}
      onClick={(event) => {
        if (!window.confirm(message)) event.preventDefault();
      }}
    >
      {children}
    </button>
  );
}
