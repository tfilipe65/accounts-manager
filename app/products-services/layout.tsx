import SectionGate from "@/components/SectionGate";

// The permission check for this area: see components/SectionGate.tsx
export default function Layout({ children }: { children: React.ReactNode }) {
  return <SectionGate section="products-services">{children}</SectionGate>;
}
