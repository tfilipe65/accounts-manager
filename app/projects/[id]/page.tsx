import { notFound } from "next/navigation";
import ProjectForm from "@/components/ProjectForm";
import { getProject, getNextPropertySequence } from "@/lib/actions/project-actions";
import { updateProjectFormAction } from "@/lib/actions/project-form-actions";
import { listCustomerOptions } from "@/lib/actions/reference-actions";
import { getLabels } from "@/lib/labels";
import { singular } from "@/lib/singular";
import { isPropertyMode } from "@/lib/actions/property-actions";

export default async function EditProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const word = singular((await getLabels()).project).toLowerCase();
  const [project, owners, ownerMode, nextSeq] = await Promise.all([getProject(Number(id)), listCustomerOptions(), isPropertyMode(), getNextPropertySequence()]);
  if (!project) notFound();

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold text-primary">Edit {word}</h1>
      <div className="rounded-lg border border-line bg-surface p-6">
        <ProjectForm initial={project} action={updateProjectFormAction.bind(null, project.id)} owners={owners} ownerMode={ownerMode} nextSeq={nextSeq} />
      </div>
    </div>
  );
}
