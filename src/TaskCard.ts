import { Menu, setIcon, setTooltip } from "obsidian";
import { otherTeamLabel, otherTeamText } from "@/foreignTasks";
import { tintMenuIcon } from "@/menuIcons";
import {
  formatEstimate,
  isTrackerTask,
  leadingPullRequest,
  leadingReview,
  PullRequest,
  PULL_REQUEST_REVIEW_COLORS,
  PULL_REQUEST_REVIEW_ICONS,
  PULL_REQUEST_STATUS_COLORS,
  PULL_REQUEST_STATUS_ICONS,
  PULL_REQUEST_STATUS_LABELS,
  pullRequestLabel,
  pullRequestReviewText,
  shortTitle,
  StreamTask,
  TASK_FLAG_COLORS,
  TASK_FLAG_ICONS,
  TASK_FLAG_LABELS,
  TASK_STATUS_COLORS,
  TASK_STATUS_ICONS,
  TASK_STATUS_LABELS,
  TaskFlag,
} from "@/tasks";

/**
 * A **task's card** — one look wherever a task is drawn: the tasks screen's board and
 * the sprint plan's board. The status colours the frame and the left stripe; the top
 * row holds the tracker key, the host's marks, the pull requests and «open the note»;
 * then the title (two lines, cut with an ellipsis); then the chips — status, estimate,
 * assignee, the ⚠ of a broken link, the flags. What the clicks do is the host's: a
 * chip with no handler is drawn locked. Sizes come from CSS (`.axonite-projects-task-card`).
 */
export interface TaskCardOptions {
  /** A person's name by their note's path; `null` — unknown. */
  personName: (path: string | null) => string | null;
  /** A sketch being typed: no «open», the chips inert. */
  draft?: boolean;
  /** Draws the title area itself (an edit field) instead of the plain title. */
  renderTitle?: (head: HTMLElement) => boolean;
  /** Draws the estimate itself (an edit field) instead of the chip. */
  renderEstimate?: (meta: HTMLElement) => boolean;
  /** A place in the top row for the host's marks (see {@link taskCardMarks}). */
  marks?: boolean;
  onTitle?: () => void;
  onStatus?: (event: MouseEvent) => void;
  onEstimate?: (chip: HTMLElement) => void;
  onAssignee?: (event: MouseEvent) => void;
  onFlags?: (event: MouseEvent) => void;
  onOpen?: () => void;
  /** The ⚠'s tooltip — a broken link at either end; none, no ⚠. */
  conflict?: string;
  /**
   * A tracked task's status and assignee take the clicks too — the boards, which write
   * them as drafts for the tracker (`plan_*`); else the tracker owns them.
   */
  trackerEditable?: boolean;
}

/** Draws the card of `task` into `parent` and returns it. */
export function renderTaskCard(
  parent: HTMLElement,
  task: StreamTask,
  options: TaskCardOptions,
): HTMLElement {
  const card = parent.createDiv({ cls: "axonite-projects-task-card" });
  card.addClass(`is-status-${task.status}`);
  for (const flag of task.flags) card.addClass(`is-${flag}`);
  card.style.setProperty("--axonite-task-status-color", TASK_STATUS_COLORS[task.status]);
  if (!options.draft) card.dataset.path = task.path;

  // The top row: the tracker key left, the marks and icons right; the title under it.
  const top = card.createDiv({ cls: "axonite-projects-task-top" });
  if (task.trackerKey) {
    const key = top.createEl("a", {
      cls: "axonite-projects-task-key",
      text: task.trackerKey,
      href: task.trackerUrl ?? "#",
    });
    if (!task.trackerUrl) key.addEventListener("click", (event) => event.preventDefault());
  }
  if (options.marks) top.createSpan({ cls: "axonite-projects-task-marks" });
  if (task.pullRequests.length > 0) renderPullRequests(top, task);
  if (!options.draft && options.onOpen) {
    const onOpen = options.onOpen;
    const open = top.createEl("button", { cls: "axonite-projects-task-open clickable-icon" });
    open.type = "button";
    setIcon(open, "file-text");
    setTooltip(open, "Открыть заметку");
    open.addEventListener("click", () => onOpen());
  }

  const head = card.createDiv({ cls: "axonite-projects-task-head" });
  if (!options.renderTitle?.(head)) {
    const title = head.createDiv({ cls: "axonite-projects-task-title", text: task.title });
    setTooltip(title, task.title, { delay: 600 });
    const onTitle = options.onTitle;
    if (onTitle) title.addEventListener("click", () => onTitle());
    else title.addClass("is-locked");
  }

  const meta = card.createDiv({ cls: "axonite-projects-task-meta" });
  if (options.draft) meta.setAttribute("inert", "");
  renderStatusChip(meta, task, options.onStatus, options.trackerEditable === true);
  if (!options.renderEstimate?.(meta)) renderEstimateChip(meta, task, options.onEstimate);
  renderAssigneeChip(meta, task, options);
  if (options.conflict) {
    const warn = meta.createSpan({ cls: "axonite-projects-task-conflict" });
    setIcon(warn, "triangle-alert");
    setTooltip(warn, options.conflict);
  }
  renderFlags(meta, task, options.onFlags);
  return card;
}

/** The card's place for the host's marks (made with `marks: true`), else its top row. */
export function taskCardMarks(card: HTMLElement): HTMLElement {
  return (
    card.querySelector<HTMLElement>(".axonite-projects-task-marks") ??
    card.querySelector<HTMLElement>(".axonite-projects-task-top") ??
    card
  );
}

/**
 * The mark of another team's task (`otherTeam`, see `foreignTasks.ts`) right after the
 * tracker key: the team's sprint by name (else its tracker project), what it means in
 * the tooltip; the card gets `is-foreign`.
 */
export function renderForeignMark(card: HTMLElement, task: StreamTask): void {
  const other = task.otherTeam;
  if (!other) return;
  card.addClass("is-foreign");
  const top = taskCardMarks(card);
  const mark = createSpan({ cls: "axonite-projects-task-foreign" });
  const key = top.querySelector(".axonite-projects-task-key");
  if (key && key.parentElement === top) top.insertBefore(mark, key.nextSibling);
  else top.prepend(mark);
  setIcon(mark.createSpan({ cls: "axonite-projects-task-foreign-icon" }), "users");
  mark.createSpan({ cls: "axonite-projects-task-foreign-name", text: otherTeamLabel(other) });
  setTooltip(mark, otherTeamText(other));
}

/** The card's estimate chip — what a host turns into a field. */
export function taskCardEstimate(card: HTMLElement): HTMLElement | null {
  return card.querySelector<HTMLElement>(".axonite-projects-task-chip.is-estimate");
}

function renderStatusChip(
  meta: HTMLElement,
  task: StreamTask,
  onStatus: ((event: MouseEvent) => void) | undefined,
  editable: boolean,
): void {
  const chip = meta.createEl("button", { cls: "axonite-projects-task-chip is-status" });
  chip.type = "button";
  const icon = chip.createSpan({ cls: "axonite-projects-task-chip-icon" });
  setIcon(icon, TASK_STATUS_ICONS[task.status]);
  icon.style.color = TASK_STATUS_COLORS[task.status];
  chip.createSpan({ text: TASK_STATUS_LABELS[task.status] });
  const tracker = isTrackerTask(task);
  const locked = tracker && !editable;
  if (locked || !onStatus) chip.addClass("is-locked");
  const unmapped = tracker && task.trackerUnmapped === true;
  if (unmapped) {
    chip.addClass("is-unmapped");
    setIcon(chip.createSpan({ cls: "axonite-projects-task-chip-warn" }), "circle-help");
  }
  setTooltip(
    chip,
    tracker
      ? (locked
          ? `Статусом владеет трекер${task.trackerStatus ? `: ${task.trackerStatus}` : ""}`
          : `Статус${task.trackerStatus ? ` (в трекере: ${task.trackerStatus})` : ""}`) +
          (unmapped ? "\nСтатус не сопоставлен — Настройки → Интеграции → Jira → Проекты" : "")
      : "Статус",
  );
  chip.addEventListener("click", (event) => {
    if (!locked) onStatus?.(event);
  });
}

function renderEstimateChip(
  meta: HTMLElement,
  task: StreamTask,
  onEstimate: ((chip: HTMLElement) => void) | undefined,
): void {
  const chip = meta.createEl("button", { cls: "axonite-projects-task-chip is-estimate" });
  chip.type = "button";
  if (task.estimate === undefined) {
    chip.addClass("is-unset");
    chip.setText("? SP");
  } else {
    chip.setText(`${formatEstimate(task.estimate)} SP`);
  }
  setTooltip(chip, "Оценка в story points");
  if (!onEstimate) chip.addClass("is-locked");
  chip.addEventListener("click", (event) => {
    event.stopPropagation();
    onEstimate?.(chip);
  });
}

function renderAssigneeChip(meta: HTMLElement, task: StreamTask, options: TaskCardOptions): void {
  const chip = meta.createEl("button", { cls: "axonite-projects-task-chip is-assignee" });
  chip.type = "button";
  const name = options.personName(task.assigneePath) ?? task.assignee ?? null;
  setIcon(chip.createSpan({ cls: "axonite-projects-task-chip-icon" }), "user");
  if (name === null) chip.addClass("is-unset");
  else chip.createSpan({ cls: "axonite-projects-task-chip-text", text: name });
  const locked = isTrackerTask(task) && options.trackerEditable !== true;
  if (locked || !options.onAssignee) chip.addClass("is-locked");
  setTooltip(
    chip,
    locked ? "Исполнителем владеет трекер" : name === null ? "Исполнитель" : `Исполнитель: ${name}`,
  );
  chip.addEventListener("click", (event) => {
    if (!locked) options.onAssignee?.(event);
  });
}

function renderFlags(
  meta: HTMLElement,
  task: StreamTask,
  onFlags: ((event: MouseEvent) => void) | undefined,
): void {
  const flags = meta.createEl("button", { cls: "axonite-projects-task-flags" });
  flags.type = "button";
  const shown: TaskFlag[] = task.flags.length > 0 ? task.flags : [];
  for (const flag of shown) {
    const icon = flags.createSpan({ cls: "axonite-projects-task-flag" });
    setIcon(icon, TASK_FLAG_ICONS[flag]);
    icon.style.color = TASK_FLAG_COLORS[flag];
  }
  if (task.localOnly) setIcon(flags.createSpan({ cls: "axonite-projects-task-flag" }), "cloud-off");
  if (shown.length === 0 && !task.localOnly) {
    flags.addClass("is-empty");
    setIcon(flags.createSpan({ cls: "axonite-projects-task-flag" }), "flag");
  }
  setTooltip(
    flags,
    [
      ...shown.map((flag) => TASK_FLAG_LABELS[flag]),
      ...(task.localOnly ? ["Не отправлять в трекер"] : []),
    ].join(", ") || "Флаги",
  );
  if (!onFlags) flags.addClass("is-locked");
  flags.addEventListener("click", (event) => onFlags?.(event));
}

/** A pull request's icon: its state's, the plain one while the state is unknown. */
export function pullRequestIcon(pr: PullRequest | undefined): string {
  return pr?.status ? PULL_REQUEST_STATUS_ICONS[pr.status] : "git-pull-request";
}

/**
 * The pull requests' mark, in the colour of the leading one's state
 * ({@link leadingPullRequest}), followed by whose move the review is
 * ({@link leadingReview}: an icon in its colour, the threads waiting for the author):
 * a click opens the menu of them — each with its state's icon, `repo #N`, its review
 * and the title cut short — and an item opens its page.
 */
function renderPullRequests(top: HTMLElement, task: StreamTask): void {
  const prs = task.pullRequests;
  const button = top.createEl("button", { cls: "axonite-projects-task-prs clickable-icon" });
  button.type = "button";
  const leading = leadingPullRequest(prs);
  const icon = button.createSpan({ cls: "axonite-projects-task-prs-icon" });
  setIcon(icon, pullRequestIcon(leading));
  if (leading?.status) icon.style.color = PULL_REQUEST_STATUS_COLORS[leading.status];
  if (prs.length > 1)
    button.createSpan({ cls: "axonite-projects-task-prs-count", text: `${prs.length}` });
  const review = leadingReview(prs);
  if (review) {
    const mark = button.createSpan({
      cls: `axonite-projects-task-review is-${review.state}`,
    });
    mark.style.color = PULL_REQUEST_REVIEW_COLORS[review.state];
    setIcon(
      mark.createSpan({ cls: "axonite-projects-task-review-icon" }),
      PULL_REQUEST_REVIEW_ICONS[review.state],
    );
    if (review.open) mark.createSpan({ text: `${review.open}` });
  }
  const now = Date.now();
  setTooltip(
    button,
    prs
      .map((pr) => {
        const state = pr.status ? ` — ${PULL_REQUEST_STATUS_LABELS[pr.status]}` : "";
        const said = pr.review ? `\n    ${pullRequestReviewText(pr.review, now)}` : "";
        return `${pullRequestLabel(pr.url)}${state}${said}`;
      })
      .join("\n"),
  );
  button.addEventListener("click", (event) => {
    const menu = new Menu();
    menu.setUseNativeMenu(false);
    for (const pr of prs) {
      menu.addItem((item) => {
        const label = pullRequestLabel(pr.url);
        const said = pr.review ? ` · ${pullRequestReviewText(pr.review, now)}` : "";
        item
          .setTitle(`${label}${said}${pr.title ? ` · ${shortTitle(pr.title)}` : ""}`)
          .setIcon(pullRequestIcon(pr))
          .onClick(() => window.open(pr.url));
        if (pr.status) tintMenuIcon(item, PULL_REQUEST_STATUS_COLORS[pr.status]);
      });
    }
    menu.showAtMouseEvent(event);
  });
}
