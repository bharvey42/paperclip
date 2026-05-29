import { type ReactNode } from "react";
import { useCompany } from "../context/CompanyContext";
import { EmptyState } from "./EmptyState";
import type { LucideIcon } from "lucide-react";

export function RequireCompany({
  children,
  icon,
  message,
  fallback,
}: {
  children: ReactNode;
  icon?: LucideIcon;
  message?: string;
  fallback?: ReactNode;
}) {
  const { selectedCompanyId } = useCompany();

  if (!selectedCompanyId) {
    if (fallback) return <>{fallback}</>;
    if (icon) return <EmptyState icon={icon} message={message ?? "Select a company to continue."} />;
    return <p className="text-sm text-muted-foreground p-6 text-center">{message ?? "Select a company to continue."}</p>;
  }

  return <>{children}</>;
}
