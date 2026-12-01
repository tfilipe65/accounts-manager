// "Properties" -> "Property", "Owners" -> "Owner", "Projects" -> "Project": the singular of a company's own word.
export const singular = (w: string): string => (/ies$/i.test(w) ? w.replace(/ies$/i, "y") : w.replace(/s$/, ""));
