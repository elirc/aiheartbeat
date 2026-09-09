"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { applicationStages, labels, localDate, needsFollowUp, priorities, projectProgress, projectStatuses,
  type Application, type Collection, type Project, type Task, type Workspace } from "@/lib/workspace-model";
import { Icon, type IconName } from "./workspace-icons";

type View = "today" | "projects" | "applications" | "tasks";
type Item = Project | Task | Application;
type Editor = { collection: Collection; item?: Item };
const emptyWorkspace: Workspace = { projects: [], tasks: [], applications: [] };
const viewDetails: Record<View, { title: string; description: string; action: string; collection: Collection }> = {
  today: { title: "Make room for progress.", description: "A little focus today. A little closer to what’s next.", action: "Add task", collection: "tasks" },
  projects: { title: "Your next big things.", description: "From the first idea to the final ship. Keep every project moving.", action: "New project", collection: "projects" },
  applications: { title: "Find your next chapter.", description: "Every opportunity, conversation, and follow-up in one place.", action: "Add application", collection: "applications" },
  tasks: { title: "One thing at a time.", description: "Capture the small steps that move your day and your projects forward.", action: "Add task", collection: "tasks" },
};

function dateLabel(value: string, today: string) {
  if (!value) return "No date";
  if (value === today) return "Today";
  return new Date(`${value}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", ...(value.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}) });
}
function completedToday(task: Task, today: string) {
  return task.done && task.completedAt && localDate(new Date(task.completedAt)) === today;
}
function isTodayTask(task: Task, today: string) {
  return task.dueDate === today || (!task.done && Boolean(task.dueDate) && task.dueDate < today) || completedToday(task, today);
}
function sortTasks(a: Task, b: Task) {
  return Number(a.done) - Number(b.done) || (a.dueDate || "9999").localeCompare(b.dueDate || "9999") || priorities.indexOf(b.priority) - priorities.indexOf(a.priority) || b.id - a.id;
}
function Pill({ value }: { value: string }) { return <span className={`ws-pill ws-${value}`}><i />{labels[value] ?? value}</span>; }
function Empty({ icon, title, detail, action, onAction }: { icon: IconName; title: string; detail: string; action?: string; onAction?: () => void }) {
  return <div className="ws-empty"><span className="ws-empty-icon"><Icon name={icon} size={25} /></span><h3>{title}</h3><p>{detail}</p>{action && <button className="ws-btn ws-secondary" onClick={onAction}><Icon name="plus" size={16} />{action}</button>}</div>;
}
function Section({ title, detail, children, action }: { title: string; detail?: string; children: ReactNode; action?: ReactNode }) {
  return <section className="ws-panel"><div className="ws-section-head"><div><h2>{title}</h2>{detail && <p>{detail}</p>}</div>{action}</div>{children}</section>;
}

export function WorkspaceView({ view }: { view: View }) {
  const [workspace, setWorkspace] = useState<Workspace>(emptyWorkspace);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [projectFilter, setProjectFilter] = useState("all");
  const [today, setToday] = useState("");
  const mutating = useRef(false);
  const requestVersion = useRef(0);
  const query = useSearchParams().toString();
  const load = useCallback(async () => {
    const version = ++requestVersion.current;
    try {
      const response = await fetch("/api/workspace", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (version === requestVersion.current && !mutating.current) {
        setWorkspace(data); setError(""); setLoaded(true);
      }
    } catch (e) { if (version === requestVersion.current) setError(e instanceof Error ? e.message : "Unable to load your workspace."); }
  }, []);
  useEffect(() => {
    void load();
    setToday(localDate());
    const refresh = () => { setToday(localDate()); if (!mutating.current) void load(); };
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(() => setToday(localDate()), 60000);
    return () => { window.removeEventListener("focus", refresh); window.clearInterval(timer); };
  }, [load]);
  useEffect(() => {
    const params = new URLSearchParams(query);
    setProjectFilter(params.get("project") || "all");
    const allowed = view === "projects" ? ["all", ...projectStatuses] : view === "applications" ? ["all", ...applicationStages, "followup"] : ["all", "today", "upcoming", "overdue", "inbox", "done"];
    const selected = params.get("followup") ? "followup" : params.get("filter") || "all";
    setFilter(allowed.includes(selected) ? selected : "all");
  }, [query, view]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function mutate(collection: Collection, data: unknown, id?: number, remove = false) {
    if (mutating.current) return false;
    mutating.current = true; ++requestVersion.current; setBusy(true); setError("");
    try {
      const response = await fetch("/api/workspace", {
        method: remove ? "DELETE" : id === undefined ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ collection, id, data }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setWorkspace(result); setNotice(remove ? "Item deleted" : id === undefined ? "Added to your workspace" : "Changes saved");
      return true;
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to save changes."); return false; }
    finally { mutating.current = false; setBusy(false); }
  }

  const detail = viewDetails[view];
  const todayTasks = workspace.tasks.filter(task => isTodayTask(task, today)).sort(sortTasks);
  const todayDone = todayTasks.filter(task => task.done).length;
  const activeProjects = workspace.projects.filter(project => project.status === "active");
  const activeApplications = workspace.applications.filter(app => !["rejected", "withdrawn"].includes(app.stage));
  const followUps = workspace.applications.filter(app => needsFollowUp(app, today)).sort((a, b) => a.followUpDate.localeCompare(b.followUpDate));
  const inboxCount = workspace.tasks.filter(task => !task.done && !task.dueDate).length;
  const matches = (...values: string[]) => values.join(" ").toLowerCase().includes(search.toLowerCase().trim());
  const projectResults = workspace.projects.filter(project => (filter === "all" || project.status === filter) && matches(project.name, project.description));
  const applicationResults = workspace.applications.filter(app => (filter === "all" || (filter === "followup" ? needsFollowUp(app, today) : app.stage === filter)) && matches(app.company, app.role, app.notes));
  const taskResults = workspace.tasks.filter(task =>
    (projectFilter === "all" || (projectFilter === "none" ? task.projectId === null : String(task.projectId) === projectFilter)) &&
    (filter === "all" || (filter === "today" ? isTodayTask(task, today) : filter === "upcoming" ? !task.done && task.dueDate > today : filter === "inbox" ? !task.done && !task.dueDate : filter === "done" ? task.done : !task.done && Boolean(task.dueDate) && task.dueDate < today)) &&
    matches(task.title, task.notes, workspace.projects.find(project => project.id === task.projectId)?.name ?? "")
  ).sort(sortTasks);

  function exportWorkspace() {
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), ...workspace }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = `pulse-workspace-${today}.json`; anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice("Workspace exported");
  }

  const taskList = (tasks: Task[]) => <ul className="ws-task-list">{tasks.map(task => {
    const project = workspace.projects.find(project => project.id === task.projectId);
    return <li key={task.id} className={task.done ? "is-done" : ""}>
      <input type="checkbox" checked={task.done} disabled={busy} aria-label={`Mark ${task.title} ${task.done ? "incomplete" : "complete"}`} onChange={() => void mutate("tasks", { done: !task.done }, task.id)} />
      <button className="ws-task-content" onClick={() => { setError(""); setEditor({ collection: "tasks", item: task }); }}><strong>{task.title}</strong><span>{project ? <><span className="ws-project-dot" />{project.name}</> : "Personal"}{task.notes ? " · Has notes" : ""}</span></button>
      <span className={`ws-priority ws-priority-${task.priority}`}>{labels[task.priority]}</span>
      <span className={`ws-task-date ${!task.done && task.dueDate && task.dueDate < today ? "ws-overdue" : ""}`}>{!task.done && task.dueDate && task.dueDate < today ? "Overdue · " : ""}{dateLabel(task.dueDate, today)}</span>
    </li>;
  })}</ul>;

  const projectCard = (project: Project, index: number) => {
    const progress = projectProgress(workspace.tasks, project.id);
    return <article className="ws-project-card" key={project.id}>
      <div className="ws-card-top"><span className={`ws-project-avatar ws-color-${index % 4}`}>{project.name.slice(0, 2).toUpperCase()}</span><Pill value={project.status} /><button className="ws-icon-btn" aria-label={`Edit ${project.name}`} onClick={() => { setError(""); setEditor({ collection: "projects", item: project }); }}><Icon name="more" /></button></div>
      <h3><button onClick={() => { setError(""); setEditor({ collection: "projects", item: project }); }}>{project.name}</button></h3>
      <p className="ws-project-description">{project.description || "Every great project starts with a small step."}</p>
      <div className="ws-progress-label"><span>{progress.total ? `${progress.done} of ${progress.total} tasks complete` : "No tasks yet"}</span><strong>{progress.percent}%</strong></div>
      <div className="ws-progress" role="progressbar" aria-label={`${project.name} task progress`} aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${progress.percent}%` }} /></div>
      <div className="ws-project-footer"><span className={project.targetDate && project.targetDate < today && project.status !== "shipped" ? "ws-overdue" : ""}><Icon name="calendar" size={14} />{project.targetDate ? dateLabel(project.targetDate, today) : "No target date"}</span><Link href={`/tasks?project=${project.id}`}>View tasks <Icon name="arrow" size={14} /></Link></div>
      {project.url && <a className="ws-project-link" href={project.url} target="_blank" rel="noreferrer">Open project <Icon name="link" size={13} /></a>}
    </article>;
  };

  const openEditor = (collection: Collection) => { setError(""); setEditor({ collection }); };
  return <div className="workspace">
    <div className="ws-topline"><span>MY WORKSPACE <span>/</span> {view === "today" ? "Today" : view === "applications" ? "Job applications" : view[0].toUpperCase() + view.slice(1)}</span><span className="ws-local"><i />Stored locally</span></div>
    <header className="ws-page-header"><div><p className="ws-eyebrow">{view === "today" && today ? new Date(`${today}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" }) : "YOUR PERSONAL HEADQUARTERS"}</p><h1>{detail.title}</h1><p>{detail.description}</p></div><button className="ws-btn ws-primary" disabled={!loaded} onClick={() => openEditor(detail.collection)}><Icon name="plus" size={18} />{detail.action}</button></header>
    {error && !editor && <div role="alert" className="ws-error">{error} <button onClick={() => void load()}>Retry loading</button></div>}
    <div className="ws-toast" role="status">{notice}</div>
    {!loaded ? <div className="ws-loading">{error ? "Your workspace is unavailable." : "Opening your workspace…"}</div> : <>
      <div className="ws-stats">
        <Link href="/tasks?filter=today" className="ws-stat"><span className="ws-stat-icon ws-color-0"><Icon name="check" /></span><span>Today’s tasks<strong>{todayTasks.length - todayDone}<small>left to do</small></strong><em>{workspace.tasks.filter(task => completedToday(task, today)).length} completed today</em></span></Link>
        <Link href="/projects" className="ws-stat"><span className="ws-stat-icon ws-color-1"><Icon name="projects" /></span><span>Active projects<strong>{activeProjects.length}<small>in motion</small></strong><em>{workspace.projects.filter(project => project.status === "shipped").length} shipped so far</em></span></Link>
        <Link href="/applications" className="ws-stat"><span className="ws-stat-icon ws-color-2"><Icon name="briefcase" /></span><span>Job applications<strong>{activeApplications.length}<small>open opportunities</small></strong><em>{workspace.applications.filter(app => app.stage === "interview").length} at interview stage</em></span></Link>
        <button className="ws-stat" onClick={() => { if (view === "applications") setFilter("followup"); else window.location.assign("/applications?followup=1"); }}><span className="ws-stat-icon ws-color-3"><Icon name="calendar" /></span><span>Follow-ups due<strong>{followUps.length}<small>need a nudge</small></strong><em>{followUps.length ? "Keep the conversation going" : "You’re all caught up"}</em></span></button>
      </div>

      {view === "today" && <>
        <div className="ws-today-grid"><Section title="Your focus for today" detail="Small steps. Real momentum." action={<span className="ws-count">{todayDone} / {todayTasks.length} done</span>}>
          {todayTasks.length ? taskList(todayTasks) : <Empty icon="sun" title="A fresh start for your day" detail="Choose a few things to focus on. Tasks due today and overdue work will appear here." action="Plan your first task" onAction={() => openEditor("tasks")} />}
          <button className="ws-add-row" onClick={() => openEditor("tasks")}><Icon name="plus" size={17} />Add a task for today</button>
          {inboxCount > 0 && <Link className="ws-inbox-link" href="/tasks?filter=inbox">{inboxCount} unscheduled {inboxCount === 1 ? "task" : "tasks"} in your inbox <Icon name="arrow" size={15} /></Link>}
        </Section><Section title="On the horizon" detail="Give your next chapter a little attention." action={<Icon name="briefcase" size={18} />}>
          {followUps.length ? <div className="ws-followups">{followUps.slice(0, 4).map(app => <button key={app.id} onClick={() => { setError(""); setEditor({ collection: "applications", item: app }); }}><span className="ws-company-avatar">{app.company.slice(0, 1).toUpperCase()}</span><span><strong>{app.company}</strong><small>{app.role}</small><em className={app.followUpDate < today ? "ws-overdue" : ""}>Follow up · {dateLabel(app.followUpDate, today)}</em></span><Icon name="arrow" size={16} /></button>)}</div> : <Empty icon="briefcase" title="Good things are ahead" detail="Track opportunities and set follow-up dates. Your next steps will show up here." action="Add an opportunity" onAction={() => openEditor("applications")} />}
          <Link href="/applications" className="ws-panel-link">View all applications <Icon name="arrow" size={16} /></Link>
        </Section></div>
        <section className="ws-project-section"><div className="ws-section-head"><div><h2>Projects in motion <span className="ws-count">{activeProjects.length}</span></h2><p>Keep the things you’re building in sight.</p></div><Link className="ws-text-link" href="/projects">All projects <Icon name="arrow" size={16} /></Link></div>
          {activeProjects.length ? <div className="ws-project-grid">{activeProjects.slice(0, 3).map(projectCard)}</div> : <div className="ws-project-start"><span className="ws-empty-icon"><Icon name="projects" size={26} /></span><div><h3>{workspace.projects.length ? "Ready to move an idea forward?" : "Big ideas deserve a place to grow."}</h3><p>{workspace.projects.length ? "Set a project to In progress to keep it in focus here." : "Create your first project, break it into tasks, and watch your progress add up."}</p></div><button className="ws-btn ws-secondary" onClick={() => openEditor("projects")}><Icon name="plus" size={17} />New project</button></div>}
        </section>
      </>}

      {view !== "today" && <>
        <div className="ws-toolbar"><div className="ws-tabs" aria-label={`${view} filters`}>
          {(view === "projects" ? ["all", ...projectStatuses] : view === "applications" ? ["all", ...applicationStages, "followup"] : ["all", "today", "upcoming", "overdue", "inbox", "done"]).map(value => <button key={value} aria-pressed={filter === value} className={filter === value ? "selected" : ""} onClick={() => setFilter(value)}>{labels[value] ?? ({ all: "All", today: "Today", upcoming: "Upcoming", overdue: "Overdue", inbox: "Inbox", done: "Completed", followup: "Follow-ups" } as Record<string, string>)[value]}</button>)}
        </div><label className="ws-search"><Icon name="search" size={17} /><input aria-label={`Search ${view}`} placeholder={`Search ${view}…`} value={search} onChange={event => setSearch(event.target.value)} /></label></div>
        {view === "projects" && (projectResults.length ? <div className="ws-project-grid">{projectResults.map(projectCard)}</div> : <div className="ws-panel"><Empty icon="projects" title={workspace.projects.length ? "No matching projects" : "What will you build next?"} detail={workspace.projects.length ? "Try a different filter or search." : "A side project, a business, a bold idea. Give it a home and take the first step."} action="New project" onAction={() => openEditor("projects")} /></div>)}
        {view === "tasks" && <>
          <div className="ws-task-toolbar"><label>Project <select value={projectFilter} onChange={event => setProjectFilter(event.target.value)}><option value="all">All projects</option><option value="none">Personal tasks</option>{workspace.projects.map(project => <option value={project.id} key={project.id}>{project.name}</option>)}</select></label><span>{taskResults.length} {taskResults.length === 1 ? "task" : "tasks"}</span></div>
          <div className="ws-panel">{taskResults.length ? taskList(taskResults) : <Empty icon="check" title={workspace.tasks.length ? "Nothing here right now" : "Start with one small step"} detail={workspace.tasks.length ? "Try another filter, or add a task to this view." : "Add a daily to-do or link a task to a project. Every completed task counts toward your progress."} action="Add task" onAction={() => openEditor("tasks")} />}<button className="ws-add-row" onClick={() => openEditor("tasks")}><Icon name="plus" size={17} />Add a task</button></div>
        </>}
        {view === "applications" && <ApplicationList applications={applicationResults} today={today} busy={busy} hasAny={workspace.applications.length > 0} onAdd={() => openEditor("applications")} onEdit={item => { setError(""); setEditor({ collection: "applications", item }); }} onStage={(app, stage) => void mutate("applications", { stage }, app.id)} />}
      </>}
      <footer className="ws-footer"><span><Icon name="pulse" size={16} /> A little progress, every day.</span><button onClick={exportWorkspace}><Icon name="download" size={15} />Export workspace</button></footer>
    </>}
    {editor && <ItemEditor key={`${editor.collection}-${editor.item?.id ?? "new"}`} editor={editor} workspace={workspace} today={today} projectFilter={projectFilter} busy={busy} error={error} onClose={() => { if (!busy) { setEditor(null); setError(""); } }} onSave={async data => { if (await mutate(editor.collection, data, editor.item?.id)) setEditor(null); }} onDelete={async () => { if (await mutate(editor.collection, undefined, editor.item?.id, true)) setEditor(null); }} />}
  </div>;
}

function ApplicationList({ applications, today, busy, hasAny, onAdd, onEdit, onStage }: { applications: Application[]; today: string; busy: boolean; hasAny: boolean; onAdd: () => void; onEdit: (app: Application) => void; onStage: (app: Application, stage: string) => void }) {
  if (!applications.length) return <div className="ws-panel"><Empty icon="briefcase" title={hasAny ? "No matching opportunities" : "Your next chapter starts here"} detail={hasAny ? "Try a different stage or search." : "Save a role you love, track each application, and remember when to follow up."} action="Add application" onAction={onAdd} /></div>;
  return <div className="ws-panel ws-table-wrap"><table className="ws-app-table"><thead><tr><th>Company / role</th><th>Stage</th><th>Applied</th><th>Follow-up</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{applications.map(app => <tr key={app.id}>
    <td><button className="ws-company" onClick={() => onEdit(app)}><span className="ws-company-avatar">{app.company.slice(0, 2).toUpperCase()}</span><span><strong>{app.company}</strong><small>{app.role}</small></span></button></td>
    <td><select className={`ws-stage-select ws-${app.stage}`} aria-label={`Stage for ${app.company} ${app.role}`} disabled={busy} value={app.stage} onChange={event => onStage(app, event.target.value)}>{applicationStages.map(stage => <option key={stage} value={stage}>{labels[stage]}</option>)}</select></td>
    <td>{app.appliedDate ? dateLabel(app.appliedDate, today) : "—"}</td><td className={needsFollowUp(app, today) ? "ws-due" : ""}>{app.followUpDate ? dateLabel(app.followUpDate, today) : "—"}{needsFollowUp(app, today) && <small>{app.followUpDate < today ? "Overdue" : "Follow up today"}</small>}</td>
    <td><div className="ws-table-actions">{app.url && <a className="ws-icon-btn" href={app.url} target="_blank" rel="noreferrer" aria-label={`Open job listing at ${app.company}`}><Icon name="link" size={17} /></a>}<button className="ws-icon-btn" aria-label={`Edit application at ${app.company}`} onClick={() => onEdit(app)}><Icon name="more" /></button></div></td>
  </tr>)}</tbody></table></div>;
}

function ItemEditor({ editor, workspace, today, projectFilter, busy, error, onClose, onSave, onDelete }: { editor: Editor; workspace: Workspace; today: string; projectFilter: string; busy: boolean; error: string; onClose: () => void; onSave: (data: unknown) => Promise<void>; onDelete: () => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => { const element = dialog.current; element?.showModal(); return () => element?.close(); }, []);
  const { collection, item } = editor;
  const project = collection === "projects" ? item as Project | undefined : undefined;
  const task = collection === "tasks" ? item as Task | undefined : undefined;
  const app = collection === "applications" ? item as Application | undefined : undefined;
  const noun = collection === "projects" ? "project" : collection === "tasks" ? "task" : "application";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "");
    const data = collection === "projects" ? { name: text("name"), description: text("description"), status: text("status"), targetDate: text("targetDate"), url: text("url") }
      : collection === "tasks" ? { title: text("title"), notes: text("notes"), priority: text("priority"), dueDate: text("dueDate"), projectId: text("projectId") ? Number(text("projectId")) : null }
      : { company: text("company"), role: text("role"), stage: text("stage"), url: text("url"), appliedDate: text("appliedDate"), followUpDate: text("followUpDate"), notes: text("notes") };
    await onSave(data);
  }
  return <dialog className="ws-dialog" ref={dialog} aria-labelledby="editor-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="ws-dialog-head"><div><p className="ws-eyebrow">YOUR WORKSPACE</p><h2 id="editor-title">{item ? "Edit" : "New"} {noun}</h2></div><button className="ws-icon-btn" aria-label="Close editor" disabled={busy} onClick={onClose}><Icon name="close" /></button></div>
    <form onSubmit={submit}><fieldset disabled={busy}>
      {collection === "projects" && <><label>Project name <input autoFocus required maxLength={160} name="name" placeholder="What are you building?" defaultValue={project?.name} /></label><label>Description <textarea name="description" maxLength={10000} rows={3} placeholder="The idea, the goal, the why…" defaultValue={project?.description} /></label><div className="ws-form-grid"><label>Status <select name="status" defaultValue={project?.status ?? "active"}>{projectStatuses.map(status => <option key={status} value={status}>{labels[status]}</option>)}</select></label><label>Target date <input type="date" name="targetDate" defaultValue={project?.targetDate} /></label></div><label>Project or repository link <input type="url" name="url" placeholder="https://" defaultValue={project?.url} /></label>{project && <p className="ws-form-hint">Progress is calculated from completed project tasks. <Link href={`/tasks?project=${project.id}`}>View project tasks →</Link></p>}</>}
      {collection === "tasks" && <><label>Task <input autoFocus required name="title" maxLength={160} placeholder="What’s the next step?" defaultValue={task?.title} /></label><div className="ws-form-grid"><label>Due date <input type="date" name="dueDate" defaultValue={task?.dueDate ?? today} /></label><label>Priority <select name="priority" defaultValue={task?.priority ?? "medium"}>{priorities.map(priority => <option key={priority} value={priority}>{labels[priority]}</option>)}</select></label></div><label>Project <select name="projectId" defaultValue={task ? task.projectId ?? "" : workspace.projects.some(project => String(project.id) === projectFilter) ? projectFilter : ""}><option value="">Personal task</option>{workspace.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label><label>Notes <textarea name="notes" rows={4} maxLength={10000} placeholder="Details, links, or a reminder for future you…" defaultValue={task?.notes} /></label><p className="ws-form-hint">Leave the date empty to keep this task in your inbox.</p></>}
      {collection === "applications" && <><div className="ws-form-grid"><label>Company <input autoFocus required name="company" maxLength={160} placeholder="Company name" defaultValue={app?.company} /></label><label>Role <input required name="role" maxLength={160} placeholder="Role title" defaultValue={app?.role} /></label></div><label>Stage <select name="stage" defaultValue={app?.stage ?? "saved"}>{applicationStages.map(stage => <option key={stage} value={stage}>{labels[stage]}</option>)}</select></label><label>Job listing link <input type="url" name="url" placeholder="https://" defaultValue={app?.url} /></label><div className="ws-form-grid"><label>Applied on <input type="date" name="appliedDate" defaultValue={app?.appliedDate} /></label><label>Follow-up date <input type="date" name="followUpDate" defaultValue={app?.followUpDate} /></label></div><label>Notes <textarea name="notes" maxLength={10000} rows={4} placeholder="Contacts, interview details, next steps…" defaultValue={app?.notes} /></label></>}
      {error && <p className="ws-error" role="alert">{error}</p>}
      {confirmDelete && <div className="ws-delete-confirm"><p>Delete this {noun}? {collection === "projects" ? "Its tasks will be kept as personal tasks. " : ""}This cannot be undone.</p><button type="button" className="ws-btn ws-danger" onClick={() => void onDelete()}>Yes, delete {noun}</button><button type="button" className="ws-btn ws-secondary" onClick={() => setConfirmDelete(false)}>Keep it</button></div>}
      <div className="ws-dialog-footer">{item && <button type="button" className="ws-delete-link" onClick={() => setConfirmDelete(true)}>Delete {noun}</button>}<div><button type="button" className="ws-btn ws-secondary" onClick={onClose}>Cancel</button><button className="ws-btn ws-primary" type="submit">{busy ? "Saving…" : item ? "Save changes" : `Create ${noun}`}</button></div></div>
    </fieldset></form>
  </dialog>;
}
