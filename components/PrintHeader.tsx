import { getLetterhead } from "@/lib/logo";

// The letterhead printed at the top of every page that is printed or saved as PDF: the company logo, name and
// details. It is invisible on screen. It sits in the root layout, so every printable document has it.
export default async function PrintHeader() {
  const l = await getLetterhead();
  if (!l.logoVersion && !l.name) return null;
  return (
    <div className="mb-6 hidden items-center gap-5 border-b border-neutral-300 pb-4 print:flex">
      {l.logoVersion && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/logo?v=${l.logoVersion}`} alt="" className="max-h-20 max-w-[16rem] object-contain" />
      )}
      <div className="text-sm leading-snug text-neutral-700">
        <div className="text-base font-semibold text-neutral-900">{l.name}</div>
        {l.nif && <div>NIPC {l.nif}</div>}
        {l.address && <div>{l.address}</div>}
        {l.contact && <div>{l.contact}</div>}
      </div>
    </div>
  );
}
