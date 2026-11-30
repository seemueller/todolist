import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  type CSSProperties,
  DragEvent,
  FormEvent,
  Fragment,
  ReactNode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  addTodo,
  addCategory,
  deleteCategory,
  deleteTodo,
  restoreTodo,
  listCategories,
  listTags,
  listTodos,
  toggleTodoDone,
  updateCategory,
  updateTodoCategory,
  updateTodoFields,
  updateTodoBoardOrder,
  updateTodoStatusAndOrder,
} from "./db";
import { DATA_CHANGED_EVENT } from "./events";
import {
  loadActiveTagFilterId,
  loadStatusFilter,
  loadTagFilters,
  loadTypeFilter,
  saveActiveTagFilterId,
  saveStatusFilter,
  saveTagFilters,
  saveTypeFilter,
  type StatusFilter,
  type TypeFilter,
} from "./listPrefs";
import { isTauri } from "./sqlClient";
import type { StatusResult, TodoFieldsPatch } from "./storeTypes";
import { matchesTagFilter, type TagFilter } from "./tagFilter";
import { CATEGORY_COLORS, Category, TODO_TYPE_LABELS, computeBoardOrder, matchesSearch, isDueToday, isVisibleOnBoard, BOARD_DONE_DAYS, todayStr, isDueUpcoming, isOverdue, needsRebalance, normalizeTags, rebalanceBoardOrders, sortBoardTodos, sortCategories, sortTodos, type TimeKind, Todo, TodoStatus, type TodoType } from "./types";
import { APP_VERSION, CHANGELOG } from "./version";
import { readableInk } from "./contrast";
import { CustomTitleBar } from "./CustomTitleBar";
import { McpSettings } from "./McpSettings";
import { DataSettings } from "./DataSettings";
import { TimeTrackingView } from "./TimeTrackingView";
import { TagFilterEditor } from "./TagFilterEditor";
import { TodoDetailModal } from "./TodoDetailModal";
import { ReminderSettings } from "./ReminderSettings";
import { useDueReminder } from "./useDueReminder";
import { TrashModal } from "./TrashModal";
import { SHORTCUTS, VIEW_SHORTCUT_KEYS, useShortcuts } from "./useShortcuts";

/** Die drei Ansichten der App. */
type ViewMode = "list" | "kanban" | "time";

/** Reihenfolge und Beschriftung der Segment-Leiste im Kopf. */
const VIEW_OPTIONS: { mode: ViewMode; label: string; Icon: typeof ListViewIcon }[] = [
  { mode: "list", label: "Liste", Icon: ListViewIcon },
  { mode: "kanban", label: "Brett", Icon: BoardViewIcon },
  { mode: "time", label: "Zeit", Icon: ClockViewIcon },
];
import { descriptionPreview } from "./markdown";
import {
  BoardViewIcon,
  ChecklistBadge,
  CategoryBadge,
  CATEGORY_BADGE_FALLBACK,
  CategorySelect,
  CheckIcon,
  ChevronLeftIcon,
  ClockViewIcon,
  CloseIcon,
  ColorPicker,
  DueDateBadge,
  FilterChip,
  IconButton,
  InlineEditInput,
  LaneDoneIcon,
  LaneProgressIcon,
  LaneWaitingIcon,
  LaneTodoIcon,
  ListViewIcon,
  Modal,
  NoteIcon,
  RecurrenceMark,
  PencilIcon,
  PlusIcon,
  TagChip,
  TagFilterSelect,
  TagIcon,
  TimeKindSelect,
  TrashIcon,
  TypeBadge,
  TypeFilterBar,
  TypeSelect,
  type TypeFilterValue,
  UpdateIcon,
} from "./ui";
import "./App.css";

/** So viele Tags zeigt eine Listenzeile; der Rest steht als „+N" dahinter. */
const LIST_VISIBLE_TAGS = 3;

type DueDateFilter = "all" | "today" | "overdue" | "upcoming" | "none";

function formatDate(dueDate: string): string {
  const [y, m, d] = dueDate.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const dateMidnight = new Date(date);
  dateMidnight.setHours(0, 0, 0, 0);

  if (dateMidnight.getTime() === today.getTime()) return "Heute";
  if (dateMidnight.getTime() === tomorrow.getTime()) return "Morgen";

  return `${d}.${m}.`;
}

const filterLabels: Record<DueDateFilter, string> = {
  all: "Alle",
  today: "Heute",
  overdue: "Überfällig",
  upcoming: "Künftig",
  none: "Ohne Datum",
};

// Das Debug-Panel ist ein Werkzeug der Entwicklung und hat im ausgelieferten
// Programm nichts zu suchen. `import.meta.env.DEV` ist im Produktionsbuild die
// Konstante false, der Zweig faellt also samt `import()` weg -- das Panel
// landet dort weder im Bundle noch als eigener Chunk. In der Entwicklung wird
// es erst geladen, wenn es zum ersten Mal gezeigt wird.
const DebugLogPanel = import.meta.env.DEV
  ? lazy(() => import("./DebugLogPanel").then((mod) => ({ default: mod.DebugLogPanel })))
  : null;

type AppProps = {
  /** Fehlermeldung aus der localStorage-Migration in main.tsx, falls sie
   *  fehlgeschlagen ist. Wird einmalig als Startwert des Fehler-Banners
   *  uebernommen -- siehe migrateLocalStorage.ts. */
  migrationError?: string | null;
};

function App({ migrationError = null }: AppProps) {
  const [todos, setTodos] = useState<Todo[]>([]);
  const [newTitle, setNewTitle] = useState("");
  const [newType, setNewType] = useState<TodoType>("task");
  const [newDueDate, setNewDueDate] = useState("");
  const [newCategoryId, setNewCategoryId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(migrationError);
  // Systembenachrichtigung zu faelligen Aufgaben; erst, wenn die Liste geladen ist.
  useDueReminder(loading ? null : todos);
  // Die zuletzt geloeschte Aufgabe, solange das Rueckgaengig angeboten wird.
  // Nur eine: das naechste Loeschen ersetzt den Eintrag, statt Hinweise zu
  // stapeln. Kein Timer -- nichts verschwindet, waehrend jemand hinsieht.
  const [justDeleted, setJustDeleted] = useState<{ id: number; title: string } | null>(null);
  // Die Aufgabe, deren Detail-Fenster offen ist. Ueber die Id, nicht ueber das
  // Objekt: die Liste bleibt so die einzige Quelle dafuer, ob die Aufgabe noch
  // existiert -- darauf baut die Loesch-Erkennung weiter unten. Das Fenster
  // selbst haelt bewusst einen eigenen, eingefrorenen Entwurf und folgt
  // spaeteren Aenderungen der Aufgabe nicht -- siehe die Begruendung in
  // TodoDetailModal.
  const [detailTodoId, setDetailTodoId] = useState<number | null>(null);
  const [burstId, setBurstId] = useState<number | null>(null);
  const [showChangelog, setShowChangelog] = useState(false);
  const [checkUpdate, setCheckUpdate] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState<string | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  // Rueckmeldung der Update-Pruefung: Fehler oder "kein Update". Ohne diese
  // Anzeige laeuft der Knopf ins Leere, wenn der Endpunkt nicht erreichbar ist.
  const [updateStatus, setUpdateStatus] = useState<{ kind: "info" | "error"; text: string } | null>(
    null,
  );
  const [dueDateFilter, setDueDateFilter] = useState<DueDateFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(loadStatusFilter);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>(loadTypeFilter);
  const [searchQuery, setSearchQuery] = useState("");
  // Tag-Filter: gespeichert wie der Statusfilter in localStorage, ein aktiver
  // fuer Liste und Brett zugleich.
  const [tagFilters, setTagFilters] = useState<TagFilter[]>(loadTagFilters);
  const [activeTagFilterId, setActiveTagFilterId] = useState<string | null>(() =>
    loadActiveTagFilterId(tagFilters)
  );
  const activeTagFilter = tagFilters.find((f) => f.id === activeTagFilterId) ?? null;
  // undefined: Editor zu; null: neuer Filter; sonst der zu bearbeitende.
  const [editingTagFilter, setEditingTagFilter] = useState<TagFilter | null | undefined>(undefined);
  // Vorschlaege fuer Tag-Feld und Editor -- alle Tags, auch die im Papierkorb.
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);

  // Category state
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryFilter, setCategoryFilter] = useState<number | null>(null);
  const [showCategoryManager, setShowCategoryManager] = useState(false);
  const [showTrash, setShowTrash] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [newCategoryColor, setNewCategoryColor] = useState(CATEGORY_COLORS[0]);
  const [newCategoryTimeKind, setNewCategoryTimeKind] = useState<TimeKind>("internal");
  const [editingCategoryId, setEditingCategoryId] = useState<number | null>(null);
  const [editingCategoryName, setEditingCategoryName] = useState("");
  const [editingCategoryColor, setEditingCategoryColor] = useState("");

  // Kanban view state
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [draggedTodoId, setDraggedTodoId] = useState<number | null>(null);
  const [dragOverLane, setDragOverLane] = useState<TodoStatus | null>(null);
  /** Wohin der laufende Zug einfuegt: Spalte und Index in der sortierten Spalte. */
  const [dropTarget, setDropTarget] = useState<{ status: TodoStatus; index: number } | null>(null);
  // Leere Menge heisst "alles zeigen" -- kein Sonderwert, kein null-fuer-alle.
  // null als Element steht fuer Aufgaben ohne Kategorie.
  const [boardCategories, setBoardCategories] = useState<Set<number | null>>(new Set());
  // Wie die Kategorien nur fuer die Sitzung und getrennt vom Typfilter der
  // Liste: wer im Brett auf Bugs schaut, will die Liste nicht mit umstellen.
  const [boardType, setBoardType] = useState<TypeFilterValue>("all");

  // Eine neue Aufgabe startet in der Kategorie und dem Typ, auf die die Ansicht
  // gerade filtert -- sonst verschwaende sie gleich nach dem Anlegen aus ihr.
  // Im Brett nur bei genau einer Kategorie; bei mehreren bleibt das Feld leer,
  // welche waere gemeint? Den Typ belegt nur der Filter des Bretts vor.
  const defaultNewCategoryId =
    viewMode === "list"
      ? categoryFilter
      : viewMode === "kanban" && boardCategories.size === 1
        ? (boardCategories.values().next().value ?? null)
        : null;
  const defaultNewType: TodoType = viewMode === "kanban" && boardType !== "all" ? boardType : "task";
  // Waehrend des Renderns angeglichen statt in einem Effekt: so steht die
  // Vorbelegung schon im selben Durchlauf im Formular. Nur beim Wechsel des
  // Filters -- eine von Hand gewaehlte Auswahl bleibt sonst stehen.
  const [prevDefaultNewCategoryId, setPrevDefaultNewCategoryId] = useState(defaultNewCategoryId);
  if (prevDefaultNewCategoryId !== defaultNewCategoryId) {
    setPrevDefaultNewCategoryId(defaultNewCategoryId);
    setNewCategoryId(defaultNewCategoryId);
  }
  const [prevDefaultNewType, setPrevDefaultNewType] = useState(defaultNewType);
  if (prevDefaultNewType !== defaultNewType) {
    setPrevDefaultNewType(defaultNewType);
    setNewType(defaultNewType);
  }

  const toggleBoardCategory = useCallback((id: number | null) => {
    setBoardCategories((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  // Debug log panel (Ctrl+Shift+L)
  const [showDebug, setShowDebug] = useState(false);
  const [showMcp, setShowMcp] = useState(false);
  const closeDebug = useCallback(() => setShowDebug(false), []);

  // Jede Aenderung der Statusleiste wird gemerkt -- die Liste soll beim
  // naechsten Start dort stehen, wo man sie verlassen hat.
  const changeStatusFilter = useCallback((value: StatusFilter) => {
    setStatusFilter(value);
    saveStatusFilter(value);
  }, []);

  // Dasselbe fuer die Typleiste.
  const changeTypeFilter = useCallback((value: TypeFilter) => {
    setTypeFilter(value);
    saveTypeFilter(value);
  }, []);

  const changeActiveTagFilter = useCallback((id: string | null) => {
    setActiveTagFilterId(id);
    saveActiveTagFilterId(id);
  }, []);

  // Speichern waehlt den Filter zugleich -- wer ihn gerade gebaut hat, will
  // sehen, was er trifft.
  function handleSaveTagFilter(filter: TagFilter) {
    const next = tagFilters.some((f) => f.id === filter.id)
      ? tagFilters.map((f) => (f.id === filter.id ? filter : f))
      : [...tagFilters, filter];
    setTagFilters(next);
    saveTagFilters(next);
    changeActiveTagFilter(filter.id);
    setEditingTagFilter(undefined);
  }

  function handleDeleteTagFilter(id: string) {
    const next = tagFilters.filter((f) => f.id !== id);
    setTagFilters(next);
    saveTagFilters(next);
    if (activeTagFilterId === id) changeActiveTagFilter(null);
    setEditingTagFilter(undefined);
  }

  /**
   * Laedt Aufgaben und Kategorien neu.
   *
   * `clearErrorOnSuccess` entscheidet, ob ein geglueckter Ladevorgang eine
   * stehende Fehlermeldung wegnimmt. Die Regel dahinter: geloescht wird nur ein
   * Fehler, der aelter ist als der Anlass des Neuladens.
   *
   * * **Mount (`false`).** Der einzige Fehler, der hier schon stehen kann, ist
   *   die Migrationswarnung aus main.tsx (ueber die migrationError-Prop). Sie
   *   ist nicht veraltet, sondern gerade erst entstanden -- der erste
   *   erfolgreiche Ladevorgang wuerde sie wegwischen, bevor sie jemand liest.
   * * **`todolist:data-changed` (`true`).** Der MCP-Server hat geschrieben, wir
   *   lesen den neuen Stand. Was hier noch steht, gehoert zu einem frueheren
   *   Versuch; bleibt es stehen, beschwert sich die App ueber etwas, das
   *   inzwischen erledigt ist.
   *
   * Jede andere Aktion (Hinzufuegen, Loeschen, ...) setzt und loescht ihren
   * eigenen Fehler selbst und geht nicht durch `refresh()`.
   */
  async function refresh(clearErrorOnSuccess = false) {
    try {
      const [items, cats, tags] = await Promise.all([
        listTodos(),
        listCategories(),
        listTags(),
      ]);
      setTodos(items);
      setCategories(cats);
      setTagSuggestions(tags);
      if (clearErrorOnSuccess) setError(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  // Der MCP-Server schreibt am Frontend vorbei in dieselbe Datenbank. Ohne
  // dieses Ereignis sieht die offene App eine ueber Claude angelegte Aufgabe
  // erst nach einem Neustart.
  //
  // `listen` gibt sein Abmelden erst spaeter zurueck. Faellt die Komponente
  // vorher weg -- unter React.StrictMode passiert genau das bei jedem Mount --,
  // muss das eintreffende Abmelden sofort gerufen werden, sonst bleibt ein
  // Zuhoerer haengen und jedes Ereignis laedt doppelt nach.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: UnlistenFn | null = null;
    let dropped = false;
    listen(DATA_CHANGED_EVENT, () => {
      refresh(true);
    }).then((stop) => {
      if (dropped) stop();
      else unlisten = stop;
    });
    return () => {
      dropped = true;
      unlisten?.();
    };
  }, []);

  // Der Interceptor selbst wird in main.tsx installiert, noch vor dem ersten
  // Render -- sonst fehlten im Panel genau die Meldungen des Starts.

  // Tastenkuerzel (src/useShortcuts.ts). Das Zielfeld fuer N und / existiert
  // in der Zeit-Ansicht nicht: dann erst zur Liste wechseln und nach dem
  // Render fokussieren -- darum der ausstehende Fokus in einer Ref, die der
  // Effekt nach dem Ansichtswechsel abholt.
  const addInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const requestFocus = useRef<{ current: HTMLInputElement | null } | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const closeShortcuts = useCallback(() => setShowShortcuts(false), []);

  const focusField = useCallback(
    (ref: { current: HTMLInputElement | null }) => {
      if (ref.current) {
        ref.current.focus();
        ref.current.select();
        return;
      }
      // Nur in der Zeit-Ansicht fehlt das Feld: erst nach dem Render der
      // Liste existiert es; die Ref haelt fest, welches gemeint war.
      requestFocus.current = ref;
      setViewMode("list");
    },
    []
  );
  useEffect(() => {
    const ref = requestFocus.current;
    if (!ref?.current) return;
    requestFocus.current = null;
    ref.current.focus();
  }, [viewMode]);

  useShortcuts(
    {
      onNew: () => focusField(addInputRef),
      onSearch: () => focusField(searchInputRef),
      onView: setViewMode,
      onHelp: () => setShowShortcuts(true),
      // Das Debug-Panel gibt es nur im Entwicklungsmodus.
      onDebug: import.meta.env.DEV ? () => setShowDebug((d) => !d) : undefined,
    },
    [addInputRef, searchInputRef]
  );

  const closeChangelog = useCallback(() => setShowChangelog(false), []);
  const closeMcp = useCallback(() => setShowMcp(false), []);
  const reloadAfterImport = useCallback(() => window.location.reload(), []);

  useEffect(() => {
    if (!checkUpdate) return;
    setCheckingUpdate(true);
    setUpdateStatus(null);
    (async () => {
      if (!isTauri()) {
        setUpdateStatus({
          kind: "info",
          text: "Updates stehen nur in der installierten App zur Verfügung, nicht im Browser.",
        });
        setCheckingUpdate(false);
        setCheckUpdate(false);
        return;
      }
      try {
        const result = await invoke<{ update_available: boolean; version?: string }>(
          "check_for_update",
        );
        if (result.update_available && result.version) {
          setUpdateAvailable(result.version);
        } else {
          setUpdateStatus({
            kind: "info",
            text: `Version ${APP_VERSION} ist aktuell. Kein Update verfügbar.`,
          });
        }
      } catch (err) {
        setUpdateStatus({ kind: "error", text: `Update-Prüfung fehlgeschlagen: ${String(err)}` });
      } finally {
        setCheckingUpdate(false);
        setCheckUpdate(false);
      }
    })();
  }, [checkUpdate]);

  const handleInstallUpdate = useCallback(async () => {
    setInstallingUpdate(true);
    try {
      await invoke("install_update");
      setUpdateAvailable(null);
      setUpdateStatus({
        kind: "info",
        text: "Update installiert. Die Anwendung startet neu, um die neue Version zu laden.",
      });
    } catch (err) {
      setUpdateAvailable(null);
      setUpdateStatus({ kind: "error", text: `Installation fehlgeschlagen: ${String(err)}` });
    } finally {
      setInstallingUpdate(false);
    }
  }, []);

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title) return;
    try {
      const dueDate = newDueDate || null;
      const todo = await addTodo(title, dueDate, newCategoryId, undefined, newType);
      setTodos((prev) => [todo, ...prev]);
      setNewTitle("");
      setNewType(defaultNewType);
      setNewDueDate("");
      setNewCategoryId(defaultNewCategoryId);
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleToggle(todo: Todo) {
    if (!todo.done) {
      setBurstId(todo.id);
      setTimeout(() => setBurstId(null), 800);
    }
    try {
      applyStatusResult(await toggleTodoDone(todo.id, !todo.done));
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  }

  /**
   * Legt das Ergebnis eines Statuswechsels in den State: die Aufgabe ersetzt
   * ihren alten Stand, eine beim Erledigen entstandene Folgeaufgabe kommt
   * vorne dazu -- ohne Nachladen. `followUp` wird abgestreift, damit es nicht
   * an der Aufgabe im State haengen bleibt.
   */
  function applyStatusResult({ followUp, ...updated }: StatusResult) {
    setTodos((prev) => {
      const next = prev.map((t) => (t.id === updated.id ? updated : t));
      return followUp ? sortTodos([followUp, ...next]) : next;
    });
  }

  async function handleDelete(id: number) {
    const doomed = todos.find((t) => t.id === id);
    try {
      await deleteTodo(id);
      setTodos((prev) => prev.filter((t) => t.id !== id));
      setJustDeleted(doomed ? { id, title: doomed.title } : null);
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleUndoDelete() {
    if (!justDeleted) return;
    try {
      const restored = await restoreTodo(justDeleted.id);
      setTodos((prev) => sortTodos([...prev, restored]));
      setJustDeleted(null);
      setError(null);
    } catch (err) {
      setError(`Wiederherstellen fehlgeschlagen: ${String(err)}`);
    }
  }

  const closeDetail = useCallback(() => setDetailTodoId(null), []);

  // Verschwindet die offene Aufgabe aus der Liste -- etwa weil ein anderer
  // MCP-Client sie geloescht hat --, faellt `detailTodo` auf null und das
  // Fenster waere kommentarlos weg. Der Entwurf ist nicht zu retten, es gibt
  // nichts mehr, wohin man ihn schreiben koennte; aber wer gerade getippt hat,
  // muss erfahren, warum sein Fenster zugeht.
  //
  // `loading` schuetzt den ersten Ladevorgang: solange er laeuft, ist die leere
  // Liste kein Loeschen, sondern nur noch kein Ergebnis.
  useEffect(() => {
    if (loading || detailTodoId === null) return;
    if (todos.some((t) => t.id === detailTodoId)) return;
    setDetailTodoId(null);
    setError("Die Aufgabe wurde zwischenzeitlich gelöscht. Nicht gespeicherte Änderungen sind verloren.");
  }, [loading, detailTodoId, todos]);

  // Faengt bewusst nichts ab: das Detail-Fenster zeigt den Fehler selbst und
  // bleibt offen, damit der Entwurf nicht verloren geht.
  async function handleSaveDetail(id: number, patch: TodoFieldsPatch) {
    const updated = await updateTodoFields(id, patch);
    setTodos((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
    // Neue Tags gleich vorschlagen, ohne Nachladen. Weggenommene bleiben bis
    // zum naechsten refresh stehen -- eine andere Aufgabe kann sie noch tragen.
    setTagSuggestions((prev) => normalizeTags([...prev, ...updated.tags]));
    setError(null);
  }

  async function handleUpdateTodoCategory(id: number, categoryId: number | null) {
    try {
      const updated = await updateTodoCategory(id, categoryId);
      setTodos((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  }

  // ── Kanban drag-and-drop ──────────────────────────────────────────────

  // Gefiltert wird im State, nicht in der Datenbank: die Aufgaben liegen ohnehin
  // vollstaendig vor, ein Nachladen je Klick waere nur traeger.
  // Erledigtes steht nur BOARD_DONE_DAYS Tage im Brett (`isVisibleOnBoard`).
  // `today` haengt am Render, damit die Spalte nach Mitternacht nachzieht.
  const boardToday = todayStr();
  const { boardTodos, hiddenDoneCount } = useMemo(() => {
    const filtered = todos.filter(
      (t) =>
        (boardCategories.size === 0 || boardCategories.has(t.category_id)) &&
        (boardType === "all" || t.type === boardType) &&
        (activeTagFilter === null || matchesTagFilter(t.tags, activeTagFilter)) &&
        matchesSearch(t, searchQuery)
    );
    const visible = filtered.filter((t) => isVisibleOnBoard(t, boardToday));
    return { boardTodos: visible, hiddenDoneCount: filtered.length - visible.length };
  }, [todos, boardCategories, boardType, activeTagFilter, searchQuery, boardToday]);

  const kanbanLanes: { status: TodoStatus; label: string; icon: ReactNode; color: string }[] = [
    { status: "waiting", label: "Wartend", icon: <LaneWaitingIcon />, color: "var(--ink-line)" },
    { status: "todo", label: "Zu tun", icon: <LaneTodoIcon />, color: "var(--info)" },
    { status: "in_progress", label: "In Bearbeitung", icon: <LaneProgressIcon />, color: "var(--highlight)" },
    { status: "done", label: "Erledigt", icon: <LaneDoneIcon />, color: "var(--success)" },
  ];

  /**
   * Schreibt den Zug weg: Position allein, wenn die Karte in ihrer Spalte
   * bleibt, sonst Status und Position in einem Schreibvorgang.
   *
   * `laneTodos` ist die sortierte Zielspalte *ohne* die gezogene Karte --
   * sonst waere die Karte ihr eigener Nachbar und ein Zug um eine Position
   * bliebe wirkungslos.
   */
  async function moveCard(todoId: number, targetStatus: TodoStatus, index: number) {
    const dragged = todos.find((t) => t.id === todoId);
    if (!dragged) return;

    // Die Nachbarschaft kommt aus dem, was der Mensch sieht: er legt die Karte
    // zwischen zwei sichtbare Karten, nicht zwischen zwei Datensaetze.
    const laneTodos = sortBoardTodos(
      boardTodos.filter((t) => t.status === targetStatus && t.id !== todoId)
    );
    const place = Math.max(0, Math.min(index, laneTodos.length));
    const beforeTodo = place > 0 ? laneTodos[place - 1] : null;
    const afterTodo = place < laneTodos.length ? laneTodos[place] : null;
    const before = beforeTodo?.board_order ?? null;
    const after = afterTodo?.board_order ?? null;

    // Wer die Karte auf ihren eigenen Platz zieht, meint keine Aenderung --
    // dafuer muss die Datenbank nicht angefasst werden. `place` zaehlt ohne
    // die gezogene Karte, ihr alter Index in der Spalte MIT ihr ist derselbe
    // Einfuegepunkt.
    const currentPlace = sortBoardTodos(
      boardTodos.filter((t) => t.status === dragged.status)
    ).findIndex((t) => t.id === todoId);
    if (dragged.status === targetStatus && place === currentPlace) {
      console.log(`drag: Aufgabe ${todoId} auf ihren eigenen Platz gezogen, nichts zu tun`);
      setDraggedTodoId(null);
      setDragOverLane(null);
      setDropTarget(null);
      return;
    }

    // Was der Rebalance-Pfad schon weggeschrieben hat. Steht ausserhalb des
    // try, weil es auch der Fehlerzweig braucht.
    const written: Todo[] = [];
    // Die Folgeaufgabe, falls der Zug eine wiederkehrende Aufgabe erledigt.
    // Getrennt von `written`, damit `followUp` nicht an der Karte im State
    // haengen bleibt -- dieselbe Trennung wie in applyStatusResult.
    let followUp: Todo | undefined;
    const withWritten = (prev: Todo[]): Todo[] => {
      const next = prev.map((t) => written.find((w) => w.id === t.id) ?? t);
      return followUp ? sortTodos([followUp, ...next]) : next;
    };

    try {
      if (needsRebalance(before, after)) {
        // Kein Platz zwischen den Nachbarn: die Spalte einmal neu
        // durchnummerieren -- und zwar ganz, auch was der Kategorie-Filter
        // gerade ausblendet. Bekaemen nur die sichtbaren Karten neue Werte,
        // stuenden die ausgeblendeten weiter auf ihren alten und tauchten
        // zwischen ihnen auf, sobald der Filter faellt.
        const fullLane = sortBoardTodos(
          todos.filter((t) => t.status === targetStatus && t.id !== todoId)
        );
        // Die gezogene Karte kommt dorthin, wo sie zwischen ihren sichtbaren
        // Nachbarn liegt; ausgeblendete behalten ihre Lage zu diesen beiden.
        const fullPlace = beforeTodo
          ? fullLane.findIndex((t) => t.id === beforeTodo.id) + 1
          : afterTodo
            ? fullLane.findIndex((t) => t.id === afterTodo.id)
            : fullLane.length;
        const ordered = [...fullLane];
        ordered.splice(fullPlace, 0, dragged);
        const positions = rebalanceBoardOrders(ordered);
        for (const { id, board_order } of positions) {
          if (id === todoId && dragged.status !== targetStatus) {
            const { followUp: spawned, ...moved } = await updateTodoStatusAndOrder(
              id,
              targetStatus,
              board_order
            );
            followUp = spawned;
            written.push(moved);
          } else {
            written.push(await updateTodoBoardOrder(id, board_order));
          }
        }
        setTodos(withWritten);
      } else {
        const order = computeBoardOrder(before, after);
        if (dragged.status === targetStatus) {
          const updated = await updateTodoBoardOrder(todoId, order);
          setTodos((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
        } else {
          applyStatusResult(await updateTodoStatusAndOrder(todoId, targetStatus, order));
        }
      }

      // Das Feuerwerk gehoert an den Wechsel nach "erledigt", nicht an jedes
      // Umsortieren innerhalb der Spalte.
      if (targetStatus === "done" && dragged.status !== "done") {
        setBurstId(todoId);
        setTimeout(() => setBurstId(null), 800);
      }
      setError(null);
      console.log(`drag: Aufgabe ${todoId} nach "${targetStatus}" an Platz ${place} verschoben`);
    } catch (err) {
      // Der Rebalance-Pfad schreibt die Spalte bewusst Karte fuer Karte --
      // tauri-plugin-sql kennt keine Transaktion ueber mehrere Aufrufe (siehe
      // Spec). Bricht er in der Mitte ab, steht die Haelfte schon in der
      // Datenbank; die muss auch auf den Schirm, sonst zeigt das Brett bis zum
      // naechsten Laden eine Reihenfolge, die es so nicht mehr gibt.
      if (written.length > 0) {
        setTodos(withWritten);
      }
      console.error(`drag: Verschieben von Aufgabe ${todoId} fehlgeschlagen:`, String(err));
      setError(String(err));
    } finally {
      setDraggedTodoId(null);
      setDragOverLane(null);
      setDropTarget(null);
    }
  }

  /** Drop auf die freie Flaeche der Spalte: ans Ende, wenn keine Karte im Spiel war. */
  function handleDropOnLane(todoId: number, targetStatus: TodoStatus) {
    const laneLength = boardTodos.filter(
      (t) => t.status === targetStatus && t.id !== todoId
    ).length;
    return moveCard(
      todoId,
      targetStatus,
      dropTarget?.status === targetStatus ? dropTarget.index : laneLength
    );
  }

  /** Obere Haelfte der Karte heisst davor, untere dahinter. */
  function handleCardDragOver(e: DragEvent, status: TodoStatus, index: number) {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    const rect = e.currentTarget.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    const next = after ? index + 1 : index;
    setDragOverLane(status);
    // dragover feuert waehrend des Ziehens laufend. Ein neues Objekt bei
    // jedem Ereignis wuerde die ganze Ansicht neu zeichnen, obwohl sich das
    // Ziel gar nicht bewegt hat.
    setDropTarget((prev) =>
      prev && prev.status === status && prev.index === next ? prev : { status, index: next }
    );
  }

  function handleCardDrop(e: DragEvent, status: TodoStatus, index: number) {
    e.preventDefault();
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    const raw = e.dataTransfer.getData("text/plain");
    const todoId = Number(raw);
    console.log(`drag: drop auf "${status}", dataTransfer="${raw}"`);
    if (!todoId) {
      console.warn(`drag: drop ohne verwertbare Aufgaben-ID (dataTransfer="${raw}")`);
      return;
    }
    moveCard(todoId, status, after ? index + 1 : index);
  }

  /** Ein abgebrochener Zug darf keine Einfuegelinie stehen lassen. */
  function handleDragEnd() {
    setDraggedTodoId(null);
    setDragOverLane(null);
    setDropTarget(null);
  }

  function handleDragStart(e: DragEvent, todoId: number) {
    setDraggedTodoId(todoId);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(todoId));
    console.log(`drag: dragstart für Aufgabe ${todoId}`);
  }

  function handleChildDragStart(e: DragEvent) {
    e.stopPropagation();
  }

  /**
   * Die freie Flaeche der Spalte -- Karten stoppen das Ereignis, hier kommt es
   * also nur an, wenn der Zeiger neben ihnen steht. Gesetzt wird nur, wenn fuer
   * diese Spalte noch kein Ziel feststeht: sonst spraenge die Linie ans Ende,
   * sobald der Zeiger durch die Luecke zwischen zwei Karten faehrt.
   */
  function handleLaneDragOver(e: DragEvent, status: TodoStatus, count: number) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDragOverLane(status);
    setDropTarget((prev) => (prev && prev.status === status ? prev : { status, index: count }));
  }

  function handleLaneDragLeave(e: DragEvent) {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setDragOverLane(null);
    setDropTarget(null);
  }

  function handleLaneDrop(e: DragEvent, targetStatus: TodoStatus) {
    e.preventDefault();
    const raw = e.dataTransfer.getData("text/plain");
    const todoId = Number(raw);
    console.log(`drag: drop auf "${targetStatus}", dataTransfer="${raw}"`);
    if (todoId) {
      handleDropOnLane(todoId, targetStatus);
    } else {
      console.warn(`drag: drop ohne verwertbare Aufgaben-ID (dataTransfer="${raw}")`);
    }
  }

  // ── Category CRUD ──────────────────────────────────────────────────────

  async function handleAddCategory(e: FormEvent) {
    e.preventDefault();
    const name = newCategoryName.trim();
    if (!name) return;
    try {
      const cat = await addCategory(name, newCategoryColor, newCategoryTimeKind);
      setCategories((prev) => sortCategories([...prev, cat]));
      setNewCategoryName("");
      setNewCategoryColor(CATEGORY_COLORS[categories.length % CATEGORY_COLORS.length]);
      setNewCategoryTimeKind("internal");
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  }

  function startEditCategory(cat: Category) {
    setEditingCategoryId(cat.id);
    setEditingCategoryName(cat.name);
    setEditingCategoryColor(cat.color);
  }

  // Die Zeitart wird mitgeschickt, obwohl sie hier nicht bearbeitet wird: der
  // Vorgabewert des Store-Vertrags ist "internal", ein Weglassen wuerde also
  // beim Umbenennen still eine Kategorie "Keine" zu Arbeitszeit machen.
  async function commitEditCategory(cat: Category) {
    const name = editingCategoryName.trim();
    if (!name) return;
    try {
      const updated = await updateCategory(cat.id, name, editingCategoryColor, cat.time_kind);
      setCategories((prev) =>
        sortCategories(prev.map((c) => (c.id === updated.id ? updated : c)))
      );
      setError(null);
    } catch (err) {
      setError(String(err));
    }
    setEditingCategoryId(null);
  }

  async function handleCategoryTimeKindChange(cat: Category, timeKind: TimeKind) {
    if (cat.time_kind === timeKind) return;
    try {
      const updated = await updateCategory(cat.id, cat.name, cat.color, timeKind);
      setCategories((prev) =>
        sortCategories(prev.map((c) => (c.id === updated.id ? updated : c)))
      );
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleDeleteCategory(id: number) {
    try {
      await deleteCategory(id);
      setCategories((prev) => prev.filter((c) => c.id !== id));
      setTodos((prev) => prev.map((t) => (t.category_id === id ? { ...t, category_id: null, category_name: null, category_color: null } : t)));
      if (categoryFilter === id) setCategoryFilter(null);
      // Bliebe die Id in der Brett-Auswahl stehen, waere ihr Chip weg, "Alle"
      // aber weiter inaktiv -- das Brett zeigte dann keine Karte mehr.
      setBoardCategories((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  }

  const closeCategoryManager = useCallback(() => {
    setShowCategoryManager(false);
    setEditingCategoryId(null);
  }, []);

  const remaining = todos.filter((t) => !t.done).length;
  const headerCount = todos.length === 0 ? "Keine Aufgaben" : `${remaining} offen`;
  const filteredTodos = todos.filter((todo) => {
    if (dueDateFilter === "today" && !isDueToday(todo.due_date)) return false;
    if (dueDateFilter === "overdue" && (!isOverdue(todo.due_date) || todo.done)) return false;
    if (dueDateFilter === "upcoming" && !isDueUpcoming(todo.due_date)) return false;
    if (dueDateFilter === "none" && todo.due_date) return false;
    if (typeFilter !== "all" && todo.type !== typeFilter) return false;
    if (statusFilter === "open" && todo.done) return false;
    if (statusFilter === "done" && !todo.done) return false;
    if (categoryFilter !== null && todo.category_id !== categoryFilter) return false;
    if (activeTagFilter && !matchesTagFilter(todo.tags, activeTagFilter)) return false;
    if (!matchesSearch(todo, searchQuery)) return false;
    return true;
  });

  const detailTodo = detailTodoId === null ? null : todos.find((t) => t.id === detailTodoId) ?? null;

  // "Offen" ist die Voreinstellung und damit kein gesetzter Filter, ueber den
  // das Band informieren muesste.
  const hasActiveFilter = dueDateFilter !== "all" || statusFilter !== "open" || typeFilter !== "all" || searchQuery || categoryFilter !== null || activeTagFilter !== null;

  // Beide Ansichten teilen sich diese eine Fehlermeldung -- die Liste zeigt
  // sie an ihrer angestammten Stelle, das Brett hat sonst keine.
  const errorBanner = error && <p className="error">Fehler: {error}</p>;

  // Ein Suchfeld fuer Liste und Brett, mit geteiltem Suchtext wie beim
  // Tag-Filter. Es steht nie in beiden Ansichten zugleich im DOM.
  const searchInput = (
    <input
      ref={searchInputRef}
      type="text"
      className="search-input"
      placeholder="Suche in Titel, Beschreibung, Tags …"
      aria-label="Suche"
      value={searchQuery}
      onChange={(e) => setSearchQuery(e.currentTarget.value)}
    />
  );

  return (
    <div className="app-shell">
      <CustomTitleBar />

      <main className="app">
        <header className="app-header">
          <h1>TodoList</h1>
          <p className="app-subtitle">{headerCount}</p>
          <div className="view-switch" role="group" aria-label="Ansicht">
            {VIEW_OPTIONS.map(({ mode, label, Icon }) => (
              <FilterChip
                key={mode}
                variant="segment"
                active={viewMode === mode}
                onClick={() => setViewMode(mode)}
                aria-label={`Zur Ansicht ${label} wechseln`}
                title={`${label} (${VIEW_SHORTCUT_KEYS[mode]})`}
              >
                <Icon />
                {label}
              </FilterChip>
            ))}
          </div>
        </header>

        {viewMode !== "time" && (
        <form className="add-form" onSubmit={handleAdd}>
          <input
            ref={addInputRef}
            type="text"
            placeholder="Was steht an?"
            value={newTitle}
            onChange={(e) => setNewTitle(e.currentTarget.value)}
          />
          <input
            type="date"
            className={newDueDate ? "date-input" : "date-input date-empty"}
            value={newDueDate}
            onChange={(e) => setNewDueDate(e.currentTarget.value)}
            title="Fälligkeitsdatum (optional)"
          />
          <CategorySelect
            categories={categories}
            value={newCategoryId}
            onValueChange={setNewCategoryId}
            placeholderLabel="Keine Kategorie"
          />
          <TypeSelect value={newType} onValueChange={setNewType} aria-label="Typ" />
          <button type="submit" aria-label="Aufgabe hinzufügen">
            <PlusIcon />
          </button>
        </form>
        )}

        {viewMode === "list" && (
          <>
            <div className="filter-bar">
          <div className="filter-row">
            {(Object.keys(filterLabels) as DueDateFilter[]).map((key) => (
              <FilterChip
                key={key}
                active={dueDateFilter === key}
                onClick={() => setDueDateFilter(key)}
              >
                {filterLabels[key]}
              </FilterChip>
            ))}
            {/* Sprechende Beschriftungen, weil "Alle" sonst zweimal vorkommt --
                einmal hier und einmal als Faelligkeitsfilter daneben. */}
            <div className="status-filter" role="group" aria-label="Status filtern">
              <FilterChip
                variant="segment"
                active={statusFilter === "all"}
                onClick={() => changeStatusFilter("all")}
                aria-label="Status Alle"
              >
                Alle
              </FilterChip>
              <FilterChip
                variant="segment"
                active={statusFilter === "open"}
                onClick={() => changeStatusFilter("open")}
                aria-label="Status Offen"
              >
                Offen
              </FilterChip>
              <FilterChip
                variant="segment"
                active={statusFilter === "done"}
                onClick={() => changeStatusFilter("done")}
                aria-label="Status Erledigt"
              >
                Erledigt
              </FilterChip>
            </div>
            {/* Eigene Leiste neben dem Statusfilter. */}
            <TypeFilterBar value={typeFilter} onValueChange={changeTypeFilter} />
          </div>
          <div className="filter-row">
            {searchInput}
            <CategorySelect
              className={categoryFilter != null ? "filter-select is-active" : "filter-select"}
              categories={categories}
              value={categoryFilter}
              onValueChange={setCategoryFilter}
              placeholderLabel="Alle Kategorien"
            />
            <TagFilterSelect
              filters={tagFilters}
              activeId={activeTagFilterId}
              onActiveChange={changeActiveTagFilter}
              onEdit={() => setEditingTagFilter(activeTagFilter ?? undefined)}
              onCreate={() => setEditingTagFilter(null)}
            />
            <IconButton
              variant="icon"
              onClick={() => setShowCategoryManager(true)}
              aria-label="Kategorien verwalten"
            >
              <TagIcon />
              Kategorien
            </IconButton>
            <IconButton variant="icon" onClick={() => setShowTrash(true)} aria-label="Papierkorb">
              <TrashIcon />
            </IconButton>
          </div>
        </div>

        {hasActiveFilter && (
          <div className="active-filters">
            <span className="filter-label">
              {filterLabels[dueDateFilter]}
              {statusFilter !== "open"
                ? ` • ${statusFilter === "all" ? "Alle Status" : "Erledigt"}`
                : ""}
              {typeFilter !== "all" ? ` • ${TODO_TYPE_LABELS[typeFilter]}` : ""}
              {categoryFilter !== null
                ? ` • ${categories.find((c) => c.id === categoryFilter)?.name || "Kategorie"}`
                : ""}
              {activeTagFilter ? ` • Tags: ${activeTagFilter.name}` : ""}
              {searchQuery ? ` • Suche: "${searchQuery}"` : ""}
            </span>
            <button
              type="button"
              className="clear-filters"
              onClick={() => {
                setDueDateFilter("all");
                changeStatusFilter("open");
                changeTypeFilter("all");
                setSearchQuery("");
                setCategoryFilter(null);
                changeActiveTagFilter(null);
              }}
            >
              Zurücksetzen
            </button>
          </div>
        )}
        {justDeleted && (
          <div className="undo-bar">
            <span>„{justDeleted.title}" gelöscht.</span>
            <button type="button" className="undo-bar-action" onClick={handleUndoDelete}>
              Rückgängig
            </button>
            <IconButton
              variant="icon"
              onClick={() => setJustDeleted(null)}
              aria-label="Hinweis schließen"
            >
              <CloseIcon />
            </IconButton>
          </div>
        )}
        {errorBanner}
        {loading && <p className="muted">Lade Aufgaben …</p>}

        {!loading && todos.length === 0 && !error && (
          <p className="muted">Noch keine Aufgaben. Lege deine erste an — Titel eintippen, Enter drücken.</p>
        )}

        {!loading && hasActiveFilter && filteredTodos.length === 0 && (
          <p className="muted">Keine Aufgaben gefunden. Setz den Filter auf „Alle“ zurück.</p>
        )}

        <ul className="todo-list">
          {filteredTodos.map((todo) => {
            const overdue = !todo.done && isOverdue(todo.due_date);
            const today = isDueToday(todo.due_date);

            return (
              <li
                key={todo.id}
                className={[
                  todo.done ? "done" : "",
                  overdue ? "overdue" : "",
                  today && !todo.done ? "due-today" : "",
                  `type-${todo.type}`,
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                <IconButton
                  variant="checkbox"
                  onClick={() => handleToggle(todo)}
                  aria-label={`${todo.title} als erledigt markieren`}
                >
                  {todo.done && <CheckIcon />}
                </IconButton>

                <span className="title" onDoubleClick={() => setDetailTodoId(todo.id)}>
                  {todo.title}
                  {todo.description && (
                    <span className="todo-note-mark" role="img" aria-label="Hat eine Beschreibung">
                      <NoteIcon />
                    </span>
                  )}
                </span>

                {todo.due_date && (
                  <DueDateBadge overdue={overdue} today={today && !todo.done}>
                    {formatDate(todo.due_date)}
                  </DueDateBadge>
                )}

                {todo.recurrence && <RecurrenceMark recurrence={todo.recurrence} />}
                <ChecklistBadge description={todo.description} />

                <TypeBadge type={todo.type} />

                {todo.tags.length > 0 && (
                  <span className="tag-list">
                    {todo.tags.slice(0, LIST_VISIBLE_TAGS).map((tag) => (
                      <TagChip key={tag} tag={tag} />
                    ))}
                    {todo.tags.length > LIST_VISIBLE_TAGS && (
                      <span
                        className="tag-chip tag-chip--more"
                        role="img"
                        title={todo.tags.slice(LIST_VISIBLE_TAGS).join(", ")}
                        aria-label={`Weitere Tags: ${todo.tags.slice(LIST_VISIBLE_TAGS).join(", ")}`}
                      >
                        +{todo.tags.length - LIST_VISIBLE_TAGS}
                      </span>
                    )}
                  </span>
                )}

                {/* Die Auswahl ist zugleich das Kategorie-Badge: sie traegt die
                    Farbe der Kategorie, ein zweites Etikett daneben waere
                    dieselbe Information noch einmal. */}
                <CategorySelect
                  className={[
                    "todo-select",
                    todo.category_id != null ? "has-category" : "",
                    todo.category_id != null && readableInk(todo.category_color) === "var(--canvas)"
                      ? "on-dark"
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  style={
                    todo.category_id != null
                      ? ({
                          "--cat-bg": todo.category_color || CATEGORY_BADGE_FALLBACK,
                          "--cat-ink": readableInk(todo.category_color),
                        } as CSSProperties)
                      : undefined
                  }
                  categories={categories}
                  value={todo.category_id}
                  onValueChange={(categoryId) => handleUpdateTodoCategory(todo.id, categoryId)}
                  placeholderLabel="—"
                  aria-label="Kategorie auswählen"
                />

                <div className="todo-actions">
                  <IconButton
                    variant="action"
                    onClick={() => setDetailTodoId(todo.id)}
                    aria-label="Aufgabe bearbeiten"
                  >
                    <PencilIcon />
                  </IconButton>
                  <IconButton
                    variant="action"
                    danger
                    onClick={() => handleDelete(todo.id)}
                    aria-label="Löschen"
                  >
                    <TrashIcon />
                  </IconButton>
                </div>

                {burstId === todo.id && (
                  <span className="done-flash" aria-hidden="true">
                    <CheckIcon />
                  </span>
                )}
              </li>
            );
          })}
        </ul>

        {!loading && todos.length > 0 && (
          <p className="footer">
            {hasActiveFilter
              ? `${filteredTodos.length} von ${todos.length} Aufgabe(n) angezeigt`
              : remaining === 0
                ? "Alles erledigt!"
                : `${remaining} von ${todos.length} Aufgabe(n) offen`}
          </p>
        )}
          </>
        )}

        {viewMode === "kanban" && (
          <>
          {errorBanner}
          {/* Die Kategoriefarbe kommt als Inline-Style aus den Daten, wie bei
              CategoryBadge auch -- hier als Rahmen, damit der aktive Chip
              weiterhin die Tintenflaeche tragen kann. */}
          <div className="board-filter-bar">
          {searchInput}
          <TypeFilterBar value={boardType} onValueChange={setBoardType} />
          <TagFilterSelect
            filters={tagFilters}
            activeId={activeTagFilterId}
            onActiveChange={changeActiveTagFilter}
            onEdit={() => setEditingTagFilter(activeTagFilter ?? undefined)}
            onCreate={() => setEditingTagFilter(null)}
          />
          <div className="board-filter" role="group" aria-label="Kategorien filtern">
            <FilterChip
              active={boardCategories.size === 0}
              onClick={() => setBoardCategories(new Set())}
              aria-label="Alle Kategorien"
            >
              Alle
            </FilterChip>
            {categories.map((category) => (
              <FilterChip
                key={category.id}
                active={boardCategories.has(category.id)}
                onClick={() => toggleBoardCategory(category.id)}
                aria-label={`Kategorie ${category.name}`}
                style={{ borderColor: category.color }}
              >
                {category.name}
              </FilterChip>
            ))}
            <FilterChip
              active={boardCategories.has(null)}
              onClick={() => toggleBoardCategory(null)}
              aria-label="Ohne Kategorie"
            >
              Ohne Kategorie
            </FilterChip>
          </div>
          </div>

          <div className="kanban-wrapper">
            {kanbanLanes.map((lane) => {
              const laneTodos = sortBoardTodos(
                boardTodos.filter((t) => t.status === lane.status)
              );
              // Wo die gezogene Karte in dieser Spalte steht -- -1, wenn sie
              // aus einer anderen kommt.
              const draggedPosition = laneTodos.findIndex((t) => t.id === draggedTodoId);
              // In dem Massstab, in dem moveCard rechnet, zaehlt die Spalte
              // ohne die gezogene Karte.
              const dropCount = laneTodos.length - (draggedPosition === -1 ? 0 : 1);

              return (
                <div
                  key={lane.status}
                  className={`kanban-lane ${dragOverLane === lane.status ? "drag-over" : ""}`}
                  onDragOver={(e) => handleLaneDragOver(e, lane.status, dropCount)}
                  onDragLeave={handleLaneDragLeave}
                  onDrop={(e) => handleLaneDrop(e, lane.status)}
                >
                  <div className="kanban-lane-header" style={{ backgroundColor: lane.color }}>
                    <span className="kanban-lane-icon">{lane.icon}</span>
                    <h3>{lane.label}</h3>
                    <span className="kanban-count">{laneTodos.length}</span>
                  </div>

                  <div className="kanban-lane-body">
                    {laneTodos.map((todo, position) => {
                      const index =
                        draggedPosition !== -1 && draggedPosition < position ? position - 1 : position;
                      // Die gezogene Karte ist kein Anker: ihr Index faellt mit
                      // dem der Karte darunter zusammen, das gaebe zwei Linien.
                      const showIndicator =
                        dropTarget?.status === lane.status &&
                        dropTarget.index === index &&
                        position !== draggedPosition;
                      const overdue = !todo.done && isOverdue(todo.due_date);
                      const today = isDueToday(todo.due_date);

                      return (
                        <Fragment key={todo.id}>
                        {showIndicator && <div className="kanban-drop-indicator" />}
                        <div
                          className={`kanban-card type-${todo.type} ${todo.done ? "done" : ""} ${overdue ? "overdue" : ""} ${today && !todo.done ? "due-today" : ""} ${
                            draggedTodoId === todo.id ? "dragging" : ""
                          }`}
                          draggable
                          onDragStart={(e) => handleDragStart(e, todo.id)}
                          onDragEnd={handleDragEnd}
                          onDragOver={(e) => handleCardDragOver(e, lane.status, index)}
                          onDrop={(e) => handleCardDrop(e, lane.status, index)}
                          onDoubleClick={() => setDetailTodoId(todo.id)}
                        >
                          <span className="kanban-card-title">{todo.title}</span>

                          {/* Die Vorschau ist eine Zeile ohne Markdown-Marker (Liste, Haken,
                              Ueberschrift): so zeigt -webkit-line-clamp zwei Zeilen Text statt
                              zwei Zeilen bis zum ersten Umbruch oder lauter "- [ ]". */}
                          {todo.description && (
                            <p className="kanban-card-description">
                              {descriptionPreview(todo.description)}
                            </p>
                          )}

                          <div className="kanban-card-meta">
                            <TypeBadge variant="kanban" type={todo.type} />
                            <ChecklistBadge variant="kanban" description={todo.description} />
                            {todo.due_date && (
                              <DueDateBadge variant="kanban" overdue={overdue} today={today && !todo.done}>
                                {formatDate(todo.due_date)}
                              </DueDateBadge>
                            )}
                            {todo.recurrence && <RecurrenceMark recurrence={todo.recurrence} />}
                            {todo.category_name && (
                              <CategoryBadge variant="kanban" color={todo.category_color}>
                                {todo.category_name}
                              </CategoryBadge>
                            )}
                            {todo.tags.map((tag) => (
                              <TagChip key={tag} variant="kanban" tag={tag} />
                            ))}
                          </div>

                          <div className="kanban-card-actions">
                              <IconButton
                                variant="kanban"
                                onDragStart={handleChildDragStart}
                                onClick={() => handleToggle(todo)}
                                aria-label={`${todo.title} Status ändern`}
                                title={todo.status === "done" ? "Zurück zu \"Zu tun\"" : "Als erledigt markieren"}
                              >
                                {todo.status === "done" ? <ChevronLeftIcon /> : <CheckIcon />}
                              </IconButton>
                              <IconButton
                                variant="kanban"
                                danger
                                onDragStart={handleChildDragStart}
                                onClick={() => handleDelete(todo.id)}
                                aria-label="Löschen"
                              >
                                <TrashIcon />
                              </IconButton>
                            </div>
                        </div>
                        </Fragment>
                      );
                    })}

                    {/* Die Linie hinter der letzten Karte: dafuer gibt es keine
                        Karte mehr, vor der sie stehen koennte. */}
                    {dropTarget?.status === lane.status && dropTarget.index >= dropCount && (
                      <div className="kanban-drop-indicator" />
                    )}

                    {laneTodos.length === 0 && (
                      <div className="kanban-lane-empty">
                        Keine Aufgaben
                      </div>
                    )}

                    {lane.status === "done" && hiddenDoneCount > 0 && (
                      <p
                        className="kanban-lane-hidden"
                        title={`Erledigte Aufgaben stehen ${BOARD_DONE_DAYS} Tage im Brett. Ältere findest du in der Liste unter „Erledigt“.`}
                      >
                        {hiddenDoneCount === 1 ? "1 ältere ausgeblendet" : `${hiddenDoneCount} ältere ausgeblendet`}
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          </>
        )}

        {viewMode === "time" && (
          <TimeTrackingView
            categories={categories}
            todos={todos}
            onManageCategories={() => setShowCategoryManager(true)}
          />
        )}

        <footer className="app-footer">
          <button
            type="button"
            className="update-btn"
            onClick={() => setCheckUpdate(true)}
            disabled={checkingUpdate}
            aria-label="Nach Updates suchen"
          >
            <UpdateIcon />
            {checkingUpdate ? "Prüfe..." : "Update"}
          </button>
          <span className="version">v{APP_VERSION}</span>
          {import.meta.env.DEV && (
            <button
              type="button"
              className="debug-btn"
              onClick={() => setShowDebug(true)}
              aria-label="Debug Logs"
            >
              Debug
            </button>
          )}
          <button
            type="button"
            className="mcp-btn"
            onClick={() => setShowMcp(true)}
            aria-label="Einstellungen"
          >
            Einstellungen
          </button>
          <button
            type="button"
            className="changelog-btn"
            onClick={() => setShowShortcuts(true)}
            title="Tastenkürzel (?)"
          >
            Tastenkürzel
          </button>
          <button
            type="button"
            className="changelog-btn"
            onClick={() => setShowChangelog(true)}
          >
            Changelog
          </button>
        </footer>
      </main>

      {/* Detail-Fenster einer Aufgabe. Der `key` erzwingt einen frischen Mount je
          Aufgabe: das Fenster nimmt seinen Entwurf und den Ausgangsstand nur beim
          ersten Render aus den Props -- ohne `key` zeigte ein Wechsel auf eine
          andere Aufgabe noch den Entwurf der vorigen. */}
      {detailTodo && (
        <TodoDetailModal
          key={detailTodo.id}
          todo={detailTodo}
          categories={categories}
          tagSuggestions={tagSuggestions}
          onSave={handleSaveDetail}
          onClose={closeDetail}
        />
      )}

      {/* Einstellungen: Erinnerung, MCP-Server (Status, Token, Client-Zeile) und Daten
          (Export/Import). Nach einem Import laedt die Seite neu -- Liste, Brett
          und Zeiterfassung halten jeweils eigenen Zustand. */}
      {showMcp && (
        <Modal variant="category" title="Einstellungen" onClose={closeMcp} closeLabel="Schließen">
          <div className="settings-body">
            <section className="settings-section" aria-label="Erinnerung">
              <h3 className="settings-heading">Erinnerung</h3>
              <ReminderSettings />
            </section>
            <section className="settings-section" aria-label="MCP-Server">
              <h3 className="settings-heading">MCP-Server</h3>
              <McpSettings />
            </section>
            <section className="settings-section" aria-label="Daten">
              <h3 className="settings-heading">Daten</h3>
              <DataSettings onImported={reloadAfterImport} />
            </section>
          </div>
        </Modal>
      )}

      {/* Uebersicht der Tastenkuerzel, gespeist aus SHORTCUTS */}
      {showShortcuts && (
        <Modal variant="changelog" title="Tastenkürzel" onClose={closeShortcuts} closeLabel="Schließen">
          <table className="shortcut-table">
            <tbody>
              {SHORTCUTS.map(({ keys, label }) => (
                <tr key={label}>
                  <td className="shortcut-keys">
                    {keys.map((k, i) => (
                      <Fragment key={k}>
                        {i > 0 && <span className="shortcut-or">oder</span>}
                        <kbd>{k}</kbd>
                      </Fragment>
                    ))}
                  </td>
                  <td>{label}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Modal>
      )}

      {/* Changelog Modal */}
      {showChangelog && (
        <Modal variant="changelog" title="Changelog" onClose={closeChangelog} closeLabel="Schließen">
            <div className="changelog-body">
              {CHANGELOG.map((entry) => (
                <div key={entry.version} className="changelog-entry">
                  <div className="changelog-version">
                    <span className="version-badge">{entry.version}</span>
                    <span className="version-date">{entry.date}</span>
                  </div>
                  <ul>
                    {entry.changes.map((change, i) => (
                      <li key={i}>{change}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
        </Modal>
      )}

      {/* Update Modal */}
      {updateAvailable && (
        <Modal variant="changelog" title="Update verfügbar" onClose={() => setUpdateAvailable(null)} closeLabel="Schließen">
          <div className="update-modal-body">
            <p>Version <strong>{updateAvailable}</strong> ist verfügbar.</p>
            <button
              type="button"
              className="update-install-btn"
              onClick={handleInstallUpdate}
              disabled={installingUpdate}
            >
              {installingUpdate ? "Wird installiert..." : "Herunterladen & installieren"}
            </button>
          </div>
        </Modal>
      )}

      {/* Rueckmeldung der Update-Pruefung */}
      {updateStatus && (
        <Modal
          variant="changelog"
          title={updateStatus.kind === "error" ? "Update fehlgeschlagen" : "Update"}
          onClose={() => setUpdateStatus(null)}
          closeLabel="Schließen"
        >
          <div className="update-modal-body">
            <p className={updateStatus.kind === "error" ? "update-status-error" : undefined}>
              {updateStatus.text}
            </p>
          </div>
        </Modal>
      )}

      {/* Category Manager Modal */}
      {showCategoryManager && (
        <Modal variant="category" title="Kategorien" onClose={closeCategoryManager} closeLabel="Schließen">

            <form className="add-category-form" onSubmit={handleAddCategory}>
              <input
                type="text"
                placeholder="Neue Kategorie..."
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.currentTarget.value)}
              />
              <ColorPicker
                value={newCategoryColor}
                onSelect={setNewCategoryColor}
                swatchLabel={(color) => `Farbe ${color} auswählen`}
              />
              <TimeKindSelect
                value={newCategoryTimeKind}
                onValueChange={setNewCategoryTimeKind}
                label="neue Kategorie"
              />
              <button type="submit">Hinzufügen</button>
            </form>

            <ul className="category-list">
              {categories.map((cat) => (
                <li key={cat.id} className="category-item">
                  {editingCategoryId === cat.id ? (
                    <>
                      <InlineEditInput
                        value={editingCategoryName}
                        onValueChange={setEditingCategoryName}
                        onCommit={() => commitEditCategory(cat)}
                        onCancel={() => setEditingCategoryId(null)}
                      />
                      <ColorPicker
                        inline
                        value={editingCategoryColor}
                        onSelect={setEditingCategoryColor}
                        swatchLabel={(color) => `Farbe ${color} auswählen`}
                      />
                    </>
                  ) : (
                    <>
                      <span
                        className="category-color-dot"
                        style={{ backgroundColor: cat.color }}
                      />
                      <span className="category-name">{cat.name}</span>
                    </>
                  )}

                  <TimeKindSelect
                    value={cat.time_kind}
                    onValueChange={(kind) => handleCategoryTimeKindChange(cat, kind)}
                    label={cat.name}
                  />

                  <div className="category-actions">
                    {editingCategoryId === cat.id ? (
                      <IconButton
                        variant="icon"
                        onClick={() => commitEditCategory(cat)}
                        aria-label="Speichern"
                      >
                        <CheckIcon />
                      </IconButton>
                    ) : (
                      <IconButton
                        variant="icon"
                        onClick={() => startEditCategory(cat)}
                        aria-label="Kategorie bearbeiten"
                      >
                        <PencilIcon />
                      </IconButton>
                    )}
                    <IconButton
                      variant="icon"
                      danger
                      onClick={() => handleDeleteCategory(cat.id)}
                      aria-label="Löschen"
                    >
                      <TrashIcon />
                    </IconButton>
                  </div>
                </li>
              ))}
            </ul>
        </Modal>
      )}

      {showTrash && (
        <TrashModal
          onClose={() => setShowTrash(false)}
          onChanged={() => {
            // Das Zuruecknehmen der Leiste ist kein Aufraeumen, sondern noetig:
            // der Papierkorb kann genau die Aufgabe treffen, auf die sie zeigt.
            // Nach dem Wiederherstellen ist sie schon zurueck, nach dem
            // endgueltigen Loeschen gibt es sie nicht mehr -- "Rueckgaengig"
            // liefe dann in ein `Todo <id> not found`, und die Leiste bliebe
            // fuer einen Versuch stehen, der nie gelingen kann.
            setJustDeleted(null);
            void refresh();
          }}
        />
      )}

      {editingTagFilter !== undefined && (
        <TagFilterEditor
          filter={editingTagFilter}
          knownTags={tagSuggestions}
          onSave={handleSaveTagFilter}
          onDelete={handleDeleteTagFilter}
          onClose={() => setEditingTagFilter(undefined)}
        />
      )}

      {DebugLogPanel && showDebug && (
        <Suspense fallback={null}>
          <DebugLogPanel onClose={closeDebug} />
        </Suspense>
      )}
    </div>
  );
}

export default App;
