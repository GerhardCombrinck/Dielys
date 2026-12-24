/**
 * One list's tasks (`android/.../ui/tasks/TaskListScreen.kt`'s web
 * counterpart). Fed by `sync/useTaskBoard.ts` — a catch-up plus a live socket
 * for as long as this page stays open. Visual design:
 * design_handoff_web_auth/Items.dc.html (2026-09) — deleting the list itself
 * moved out of this page's header (now a settings gear, matching Lists) and
 * lives only in the list-row menu on the Lists overview, same as the mockup.
 */
import { type CSSProperties, useState } from "react";
import { useSession } from "../auth/SessionContext.js";
import { getAccent } from "../domain/accentStore.js";
import { accentColor, hashedAccent } from "../domain/accents.js";
import { getNewItemsOnTop } from "../domain/uiPrefs.js";
import { useI18n } from "../i18n/I18nContext.js";
import { navigate } from "../router.js";
import { useTaskBoard } from "../sync/useTaskBoard.js";
import { focusAndSelect } from "../ui/focusAndSelect.js";
import {
  BackChevronIcon,
  BellIcon,
  CheckIcon,
  ChevronDownIcon,
  DotsVerticalIcon,
  GearIcon,
  HelpIcon,
  LogoMarkIcon,
  Spinner,
  StarIcon,
} from "../ui/icons.js";
import { playTickChime } from "../ui/tickChime.js";
import { useDragReorder } from "../ui/useDragReorder.js";
import { MoveToListDialog } from "./MoveToListDialog.js";
import { NotifyDialog } from "./NotifyDialog.js";

const DONE_EXPANDED_KEY_PREFIX = "dielys.doneExpanded.";

function readDoneExpanded(listId: string): boolean {
  try {
    return localStorage.getItem(DONE_EXPANDED_KEY_PREFIX + listId) === "1";
  } catch {
    return false;
  }
}

function writeDoneExpanded(listId: string, expanded: boolean): void {
  try {
    localStorage.setItem(DONE_EXPANDED_KEY_PREFIX + listId, expanded ? "1" : "0");
  } catch {
    // Best-effort — the section just starts collapsed next time.
  }
}

export function ListPage({ listId }: { listId: string }) {
  const session = useSession();
  const { t } = useI18n();
  const board = useTaskBoard(listId, session.deviceId);
  const [newTitle, setNewTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [taskDraft, setTaskDraft] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [doneExpanded, setDoneExpanded] = useState(() => readDoneExpanded(listId));
  const [error, setError] = useState<string | null>(null);
  const [notifyOpen, setNotifyOpen] = useState(false);
  // The task whose "Move to…" was picked, while the list picker is up for it.
  const [moving, setMoving] = useState<string | null>(null);
  const reorder = useDragReorder(
    board.active.map((task) => task.id),
    board.move,
  );
  const activeById = new Map(board.active.map((task) => [task.id, task]));
  const shownActive = reorder.order.flatMap((id) => activeById.get(id) ?? []);

  const accent = accentColor(getAccent(listId) ?? hashedAccent(listId));
  // An archived list is put away (ADR 0014): it still opens, to be read, but
  // nothing on it changes until it is restored — no adding, ticking, starring,
  // renaming or dragging.
  const readOnly = board.list?.archived === true;

  async function handleAdd(): Promise<void> {
    const title = newTitle.trim();
    if (title === "" || adding) return;
    setAdding(true);
    try {
      await board.add(title, getNewItemsOnTop());
      setNewTitle("");
    } catch {
      setError(t("list.errorAdd"));
    } finally {
      setAdding(false);
    }
  }

  function toggleDoneExpanded(): void {
    const next = !doneExpanded;
    setDoneExpanded(next);
    writeDoneExpanded(listId, next);
  }

  return (
    <div className="page" style={{ "--list-accent": accent } as CSSProperties}>
      <header className="page-header">
        <button
          className="icon-button"
          type="button"
          aria-label={t("list.backToLists")}
          onClick={() => navigate("/")}
        >
          <BackChevronIcon />
        </button>
        <span className="accent-dot" style={{ background: accent, marginLeft: "6px" }} />
        {editingTitle && !readOnly ? (
          <input
            ref={focusAndSelect}
            className="text-input inline-edit"
            aria-label={t("list.renameTitle")}
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={() => {
              void board.renameList(titleDraft);
              setEditingTitle(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") setEditingTitle(false);
            }}
          />
        ) : (
          <button
            type="button"
            className="page-title-button"
            disabled={readOnly}
            title={readOnly ? undefined : t("list.renameTitle")}
            onClick={() => {
              setTitleDraft(board.list?.title ?? "");
              setEditingTitle(true);
            }}
          >
            <h1>{board.list?.title ?? (board.loaded ? t("list.untitled") : "…")}</h1>
          </button>
        )}
        {board.shared && (
          <button
            className="icon-button"
            type="button"
            aria-label={t("list.notifications")}
            onClick={() => setNotifyOpen(true)}
          >
            <BellIcon filled={board.notify.length > 0} />
          </button>
        )}
        <button
          className="icon-button"
          type="button"
          aria-label={t("help.title")}
          onClick={() => navigate("/help")}
        >
          <HelpIcon />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={t("common.settings")}
          onClick={() => navigate("/settings")}
        >
          <GearIcon />
        </button>
      </header>

      {notifyOpen && (
        <NotifyDialog
          chosen={board.notify}
          onSave={(events) => {
            board.setNotify(events);
            setNotifyOpen(false);
          }}
          onDismiss={() => setNotifyOpen(false)}
        />
      )}

      {moving !== null && (
        <MoveToListDialog
          targets={board.moveTargets}
          onPick={(targetListId) => {
            const task = activeById.get(moving);
            if (task !== undefined) board.moveToList(task, targetListId, getNewItemsOnTop());
            setMoving(null);
          }}
          onDismiss={() => setMoving(null)}
        />
      )}

      {error !== null && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}

      {!board.loaded && (
        <div className="page-spinner">
          <Spinner muted />
        </div>
      )}

      {board.loaded && board.active.length === 0 && board.done.length === 0 && (
        <div className="empty-state">
          <div className="empty-state-body">{t("list.emptyBody")}</div>
        </div>
      )}

      {board.active.length > 0 && (
        <ul className="row-list">
          {shownActive.map((task) => (
            <li key={task.id} className="task-row" {...(readOnly ? {} : reorder.rowProps(task.id))}>
              {!readOnly && (
                <span className="drag-handle" aria-hidden="true">
                  ⠿
                </span>
              )}
              <button
                type="button"
                className="icon-button checkbox"
                aria-label={t("list.markDone", { title: task.title })}
                disabled={readOnly}
                onClick={() => {
                  playTickChime();
                  void board.setDone(task, true);
                }}
              >
                <span className="checkbox-box" />
              </button>

              <div className="row-title-wrap">
                {editingTaskId === task.id && !readOnly ? (
                  <input
                    ref={focusAndSelect}
                    className="text-input inline-edit"
                    value={taskDraft}
                    onChange={(e) => setTaskDraft(e.target.value)}
                    onBlur={() => {
                      void board.rename(task, taskDraft);
                      setEditingTaskId(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                      if (e.key === "Escape") setEditingTaskId(null);
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="row-title"
                    disabled={readOnly}
                    onClick={() => {
                      setTaskDraft(task.title);
                      setEditingTaskId(task.id);
                    }}
                  >
                    {task.title}
                  </button>
                )}
              </div>

              <button
                type="button"
                className={task.starred ? "icon-button starred" : "icon-button"}
                aria-label={task.starred ? t("list.unstar") : t("list.star")}
                style={task.starred ? undefined : { opacity: 0.5 }}
                disabled={readOnly}
                onClick={() => void board.setStarred(task, !task.starred)}
              >
                <StarIcon filled={task.starred} />
              </button>

              {!readOnly && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t("list.taskOptions")}
                  onClick={() => setMenuFor(menuFor === task.id ? null : task.id)}
                >
                  <DotsVerticalIcon />
                </button>
              )}

              {menuFor === task.id && !readOnly && (
                <>
                  <button
                    type="button"
                    className="menu-overlay"
                    aria-label={t("common.closeMenu")}
                    onClick={() => setMenuFor(null)}
                  />
                  <div className="menu-popover">
                    <button
                      type="button"
                      onClick={() => {
                        setTaskDraft(task.title);
                        setEditingTaskId(task.id);
                        setMenuFor(null);
                      }}
                    >
                      {t("common.edit")}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuFor(null);
                        setMoving(task.id);
                      }}
                    >
                      {t("list.moveTo")}
                    </button>
                    <button
                      type="button"
                      className="menu-danger"
                      onClick={() => {
                        setMenuFor(null);
                        void board.remove(task);
                      }}
                    >
                      {t("common.delete")}
                    </button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {board.done.length > 0 && (
        <div className="done-section">
          <button type="button" className="done-toggle" onClick={toggleDoneExpanded}>
            <span>{t("list.doneCount", { n: board.done.length })}</span>
            <ChevronDownIcon rotated={doneExpanded} />
          </button>
          {doneExpanded && (
            <ul className="row-list" style={{ gap: 0 }}>
              {board.done.map((task) => (
                <li key={task.id} className="task-row done">
                  <button
                    type="button"
                    className="icon-button checkbox"
                    aria-label={t("list.markNotDone", { title: task.title })}
                    disabled={readOnly}
                    onClick={() => void board.setDone(task, false)}
                  >
                    <span className="checkbox-box checked">
                      <CheckIcon />
                    </span>
                  </button>
                  <span className="done-title">{task.title}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {readOnly ? (
        <p className="archived-note">{t("list.archivedReadOnly")}</p>
      ) : (
        <form
          className="add-bar"
          onSubmit={(e) => {
            e.preventDefault();
            void handleAdd();
          }}
        >
          <input
            className="text-input"
            placeholder={t("list.addItemPlaceholder")}
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
          />
          <button
            className={newTitle.trim() === "" ? "add-bar-submit" : "add-bar-submit ready"}
            type="submit"
            aria-label={t("list.addItem")}
            disabled={adding || newTitle.trim() === ""}
          >
            <LogoMarkIcon />
          </button>
        </form>
      )}
    </div>
  );
}
