import { useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceMap } from "./components/WorkspaceMap";
import {
  uid,
  parseGPX,
  initialWorkspace,
  review,
  exportGPX,
  validateWorkspace,
  colors,
} from "./utils/workspace";
import {
  loadWorkspace,
  saveWorkspace,
  download,
  migrateCurrentOnlyStorage,
} from "./utils/localStore";
import { currentWorkspace } from "./utils/currentWorkspace";
import {
  cloudEnabled,
  loadCloudWorkspace,
  saveCloudWorkspace,
  stageCloudWorkspace,
  loadLibraryContent,
} from "./utils/cloudStore";
import { compactLibraryWorkspace } from "./utils/compactLibrary.js";
import { buildLibraryBackup } from "./utils/libraryBackup.js";
import { readGPXFile, originalContent } from "./utils/gpxFiles";
import { splitTrace } from "./utils/editorGeometry";
import { routedEdit } from "./utils/routing";
import { editorRouteKey } from "./utils/editorRoutes";
import {
  mergeRoutePoints,
  orderedMergeElements,
  sameEndpoint,
} from "./utils/mergeRoutes";
import { ViewerLibrary } from "./components/ViewerLibrary";
import { RouteDetails } from "./components/RouteDetails";
import { readLibraryOrders } from "./utils/libraryOrder";
import { libraryAnnotations } from "./utils/libraryAnnotations";
import { copyWaypoints, collectWaypoints, getGroupWaypoints, upsertGroupWaypoint, removeGroupWaypoint } from "./utils/waypoints.js";
import { WaypointDialog } from "./components/WaypointDialog";
import { BackupMenu } from "./components/BackupMenu";
import { replacementContext, linkReplacementTarget, replaceLibraryRoute } from "./utils/routeReplacement.js";
import { viewerLibrary } from "./utils/viewerLibrary";
import { SegmentNameDialog } from "./components/SegmentNameDialog";
import { emptyRouteFilters } from "./utils/routeFilters";
import "./workspace.css";
import "./editor.css";
import "./workspaceNavigation.css";
import "./editorFiles.css";
import "./dockInterface.css";
import "./routeDetails.css";
const clone = (value) => structuredClone(value);
const toggle = (items, id) =>
  items.includes(id) ? items.filter((x) => x !== id) : [...items, id];
const contentKey = (item) => `${item.kind || (item.points ? "segment" : "route")}:${item.id}:${item.contentRevision ?? 0}`;
function readDetailId() {
  try {
    return location.hash.startsWith("#recorrido/")
      ? decodeURIComponent(location.hash.slice("#recorrido/".length)) : null;
  } catch { return null; }
}

export default function LocalApp({ onLogout }) {
  const [workspace, setWorkspace] = useState("view");
  const [routeFilters, setRouteFilters] = useState({ ...emptyRouteFilters });
  const [detailId, setDetailId] = useState(readDetailId);
  const [libraryOrders, setLibraryOrders] = useState(readLibraryOrders);
  const overviewBounds = useRef(null);
  function switchWorkspace(value) {
    cancelRouting();
    setDrawing(false);
    setIssues(null);
    setWorkspace(value);
    setWaypointRequest(null);
    if (detailId) closeDetails(false);
  }
  const [routing, setRouting] = useState(
    () => localStorage.getItem("tudagpx-routing-mode-v3") !== "free",
  );
  // The owner explicitly authorized automatic BRouter calculation by default.
  const [routingConsent, setRoutingConsent] = useState(true);

  const [routingBusy, setRoutingBusy] = useState(false);
  const routingJob = useRef(null);
  function cancelRouting() {
    routingJob.current?.abort();
    routingJob.current = null;
    setRoutingBusy(false);
  }
  function changeRouting(value) {
    cancelRouting();
    setRouting(value);
    localStorage.setItem("tudagpx-routing-mode-v3", value ? "roads" : "free");
  }

  const [editorMode, setEditorMode] = useState("edit"),
    [crop, setCrop] = useState(null);
  const [data, setData] = useState(null),
    [fatal, setFatal] = useState(""),
    [saved, setSaved] = useState("Cargando…");
  const latestData = useRef(data);
  latestData.current = data;
  const [replacing, setReplacing] = useState(false);
  const [loadedGeometry, setLoadedGeometry] = useState({});
  const geometrySnapshot = useRef(loadedGeometry);
  geometrySnapshot.current = loadedGeometry;
  const geometryJobs = useRef(new Map());
  const backupBusy = useRef(false);
  const libraryItems = useMemo(() => data ? viewerLibrary(data) : [], [data]);
  const displayItems = useMemo(() => libraryItems.map((item) => {
    const loaded = loadedGeometry[contentKey(item)];
    if (!loaded) return item;
    return { ...loaded, ...item, tracks: loaded.tracks, ...(item.kind === "segment" ? { points: loaded.points } : {}), geometryLoaded: true };
  }), [libraryItems, loadedGeometry]);
  const detailSource = displayItems.find((item) => item.id === detailId);
  const detailAnnotations = useMemo(() => libraryAnnotations(detailSource), [detailSource]);
  const [tab, setTab] = useState("routes");
  const [visibleRoutes, setVisibleRoutes] = useState([]);
  const [bounds, setBounds] = useState(null),
    [focus, setFocus] = useState(null);
  const wantedGeometry = useRef(new Set());
  wantedGeometry.current = new Set(workspace === "view" ? (detailId ? [detailId] : visibleRoutes) : []);
  useEffect(() => {
    const wanted = wantedGeometry.current;
    const entries = libraryItems.filter((item) => item.contentStored && wanted.has(item.id));
    const keys = new Set(entries.map(contentKey));
    setLoadedGeometry((current) => Object.keys(current).some((key) => !keys.has(key))
      ? Object.fromEntries(Object.entries(current).filter(([key]) => keys.has(key))) : current);
    let active = true;
    let index = 0;
    async function worker() {
      while (active && index < entries.length) {
        const item = entries[index++];
        const key = contentKey(item);
        if (geometrySnapshot.current[key]) continue;
        try {
          let job = geometryJobs.current.get(key);
          if (!job) {
            job = loadLibraryContent(item);
            geometryJobs.current.set(key, job);
            job.finally(() => { if (geometryJobs.current.get(key) === job) geometryJobs.current.delete(key); }).catch(() => {});
          }
          const loaded = await job;
          const current = latestData.current && viewerLibrary(latestData.current).find((entry) => entry.id === item.id);
          if (active && wantedGeometry.current.has(item.id) && current && contentKey(current) === key)
            setLoadedGeometry((previous) => previous[key] ? previous : { ...previous, [key]: loaded });
        } catch (error) {
          if (active) setNotice(`No se ha podido cargar el recorrido: ${error.message}`);
        }
      }
    }
    for (let workerIndex = 0; workerIndex < Math.min(2, entries.length); workerIndex++) void worker();
    return () => { active = false; };
  }, [libraryItems, visibleRoutes, detailId, workspace]);
  useEffect(() => {
    const navigate = () => {
      const id = readDetailId();
      cancelRouting();
      setDrawing(false);
      setIssues(null);
      setWaypointRequest(null);
      setDetailId(id);
      setWorkspace("view");
      const item = data && viewerLibrary(data).find((entry) => entry.id === id);
      if (item) focusLibraryItems([item]);
      else if (!id && overviewBounds.current) setFocus({ bounds: overviewBounds.current, token: uid() });
    };
    window.addEventListener("popstate", navigate);
    return () => window.removeEventListener("popstate", navigate);
  }, [data]);
  const [active, setActive] = useState(null),
    [pointIndex, setPointIndex] = useState(0),
    [drawing, setDrawing] = useState(false);
  const [past, setPast] = useState([]),
    [mergeSelection, setMergeSelection] = useState([]),
    [future, setFuture] = useState([]),
    [issues, setIssues] = useState(null),
    [accept, setAccept] = useState(false);
  const [notification, setNotification] = useState(null);
  const notice = notification?.message || "";
  function setNotice(message) {
    setNotification(message ? { message } : null);
  }
  useEffect(() => {
    if (!notification) return;
    const timer = setTimeout(() => setNotification(null), 5000);
    return () => clearTimeout(timer);
  }, [notification]);
  const [segmentRequest, setSegmentRequest] = useState(null);
  const [routeRequest, setRouteRequest] = useState(null);
  const [waypointRequest, setWaypointRequest] = useState(null);
  const [outputRequest, setOutputRequest] = useState(null);
  const [importing, setImporting] = useState(false);
  const fileInput = useRef(),
    backupInput = useRef(),
    queue = useRef(Promise.resolve()),
    revision = useRef(0);
  useEffect(() => {
    let alive = true;
    migrateCurrentOnlyStorage()
      .then(() => (cloudEnabled ? loadCloudWorkspace() : loadWorkspace()))
      .then((value) => {
        if (alive) {
          const loaded = value
              ? currentWorkspace(validateWorkspace(value))
              : initialWorkspace();
          setData(loaded);
          const item = viewerLibrary(loaded).find((entry) => entry.id === readDetailId());
          if (item) focusLibraryItems([item]);
          else if (readDetailId()) {
            setDetailId(null);
            history.replaceState(null, "", location.pathname + location.search);
          }
          setSaved("Guardado local");
        }
      })
      .catch((error) => {
        if (alive)
          setFatal(
            cloudEnabled
              ? `No se ha podido abrir tu biblioteca privada. No se ha sobrescrito ningún dato. ${error.message || "Comprueba la conexión y vuelve a cargar."}`
              : "No se ha podido abrir el almacenamiento local. No se ha sobrescrito ningún dato. Comprueba que este navegador permite IndexedDB y vuelve a cargar.",
          );
      });
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    if (!data) return;
    const rev = ++revision.current;
    setSaved("Guardando…");
    queue.current = queue.current
      .catch(() => {})
      .then(async () => {
        await saveWorkspace(data);
        if (cloudEnabled) await stageCloudWorkspace(data);
        if (cloudEnabled && revision.current === rev)
          setSaved("Guardado local · pendiente de Neon");
      });
    queue.current
      .then(() => (cloudEnabled ? saveCloudWorkspace(data) : undefined))
      .then(() => {
        if (revision.current === rev) {
          if (cloudEnabled && (data.routes.some((item) => !item.contentStored || item.originalBase64 || item.original) || data.segments.some((item) => !item.contentStored)))
            setData(compactLibraryWorkspace(data, { confirmed: true }));
          setSaved(
            cloudEnabled ? "Guardado en Neon" : "Guardado en este navegador",
          );
        }
      })
      .catch((error) => {
        setSaved(
          cloudEnabled
            ? `No guardado en Neon: ${error.message} Descarga una copia.`
            : "Error de guardado: descarga una copia de seguridad",
        );
      });
  }, [data]);
  function update(fn) {
    cancelRouting();
    revision.current++;
    setSaved("Guardando…");
    setData((d) => fn(d));
  }

  function deleteItem(collection, item) {
    if (
      !window.confirm(
        `¿Borrar definitivamente «${item.name}» de la biblioteca? No habrá papelera ni historial para recuperarlo. Las copias abiertas en el editor se conservarán.`,
      )
    )
      return;
    update((d) => ({
      ...d,
      [collection]: d[collection].filter((entry) => entry.id !== item.id),
    }));
    setVisibleRoutes((ids) => ids.filter((id) => id !== item.id));
    if (detailId === item.id) closeDetails();
    setNotice(
      "Elemento eliminado definitivamente de la biblioteca. Las copias abiertas se conservan.",
    );
  }
  function requestOutput(kind, elements, name, execute, alwaysReview = false) {
    cancelRouting();
    const findings = review(elements);
    try {
      const xml = exportGPX(elements, name);
      const parsed = parseGPX(xml);
      if (parsed.waypoints.length !== collectWaypoints(elements).length)
        throw new Error("El GPX generado no conserva todos los waypoints.");
      if (
        parsed.tracks.length !== elements.length ||
        parsed.tracks.some(
          (track, i) => track.length !== elements[i].points.length,
        )
      )
        throw new Error(
          "El GPX generado no conserva todos los tramos y puntos.",
        );
    } catch (error) {
      findings.push({ blocking: true, message: error.message });
    }
    const relevant =
      kind === "export" ? findings : findings.filter((issue) => issue.blocking);
    if (relevant.length || alwaysReview) {
      setDrawing(false);
      setOutputRequest({ kind, execute });
      setIssues(relevant);
      setAccept(false);
    } else execute();
  }
  function edit(next) {
    setMergeSelection([]);
    const previousDraft = clone(latestData.current.draft);
    setPast((p) => [...p, previousDraft].slice(-80));
    setFuture([]);
    update((d) => ({
      ...d,
      draft: typeof next === "function" ? next(d.draft) : next,
    }));
    setIssues(null);
    setCrop(null);
  }
  function undo() {
    if (!past.length) return;
    setWaypointRequest(null);
    setFuture((f) => [clone(data.draft), ...f]);
    update((d) => ({ ...d, draft: past.at(-1) }));
    setPast((p) => p.slice(0, -1));
    setDrawing(false);
    setIssues(null);
    setCrop(null);
  }
  function redo() {
    if (!future.length) return;
    setWaypointRequest(null);
    setPast((p) => [...p, clone(data.draft)]);
    update((d) => ({ ...d, draft: future[0] }));
    setFuture((f) => f.slice(1));
    setDrawing(false);
    setIssues(null);
    setCrop(null);
  }

  function focusPoints(points) {
    setFocus({ points, token: uid() });
  }
  function focusLibraryItems(items) {
    focusPoints(items.flatMap((item) => item.bounds
      ? [{ lat: item.bounds.south, lon: item.bounds.west }, { lat: item.bounds.north, lon: item.bounds.east }]
      : item.tracks.flat()));
  }
  function openDetails(item) {
    if (!detailId) overviewBounds.current = bounds;
    setDetailId(item.id);
    history.pushState({ tudagpxDetail: true }, "", `#recorrido/${encodeURIComponent(item.id)}`);
    focusLibraryItems([item]);
  }
  function closeDetails(restoreView = true) {
    setDetailId(null);
    if (restoreView && history.state?.tudagpxDetail) history.back();
    else history.replaceState(null, "", location.pathname + location.search);
    if (restoreView && overviewBounds.current) setFocus({ bounds: overviewBounds.current, token: uid() });
  }
  function changeLibraryOrder(order) {
    const next = { ...libraryOrders, [tab]: order };
    setLibraryOrders(next);
    try { localStorage.setItem("tudagpx-library-order-v1", JSON.stringify(next)); } catch { /* Sorting remains usable if browser storage is full. */ }
  }
  function saveItemMetadata(item, metadata) {
    const key = item.kind === "segment" ? "segments" : "routes";
    const fields = {
      name: metadata.name.trim(),
      completed: metadata.completed,
      description: metadata.description,
      author: metadata.author,
      technicalDifficulty: metadata.technicalDifficulty,
      physicalDifficulty: metadata.physicalDifficulty,
    };
    update((current) => ({ ...current, [key]: current[key].map((entry) => entry.id === item.id
      ? { ...entry, ...fields } : entry) }));
    setNotice("Datos guardados. El GPX original no se ha modificado.");
  }
  async function downloadLibraryItem(item) {
    try {
      const loaded = await loadLibraryContent(item, item.kind === "route" ? { original: true } : {});
      if (item.kind === "route") {
        download(originalContent(loaded), item.filename || `${item.name}.gpx`);
        return;
      }
      const elements = [{ ...loaded, points: loaded.points }];
      requestOutput("export", elements, item.name, () => download(exportGPX(elements, item.name), `${item.name}.gpx`));
    } catch (error) {
      setNotice(`No se ha podido descargar el GPX: ${error.message}`);
    }
  }
  async function downloadBackup() {
    if (backupBusy.current) return;
    backupBusy.current = true;
    setNotice("Preparando copia completa…");
    try {
      const backup = await buildLibraryBackup(data, loadLibraryContent, (done, total) => setNotice(`Preparando copia completa: ${done}/${total}`));
      download(backup, "TudaGPX-copia.json", "application/json");
      setNotice("Copia completa preparada con originales y trabajo abierto.");
    } catch (error) {
      setNotice(`No se ha descargado la copia: ${error.message}`);
    } finally { backupBusy.current = false; }
  }
  async function importFiles(event) {
    const files = [...event.target.files];
    event.target.value = "";
    await importRouteFiles(files);
  }
  async function importRouteFiles(files, editorOnly = false) {
    if (importing) return;
    if (!files.length) return;
    setImporting(true);
    const routes = [],
      errors = [];
    for (const file of files) {
      try {
        if (file.size > 25 * 1024 * 1024)
          throw new Error("El límite por archivo es 25 MB.");
        routes.push(await readGPXFile(file));
      } catch (e) {
        errors.push(`${file.name}: ${e.message}`);
      }
    }
    if (routes.length) {
      if (editorOnly) {
        const copies = routes.flatMap((route) => editorCopies(route, false));
        edit((draft) => [...draft, ...copies]);
        selectElement(copies[0].id);
        setTool("edit");
      } else {
        update((d) => ({ ...d, routes: [...d.routes, ...routes] }));
        setVisibleRoutes((v) => [...v, ...routes.map((r) => r.id)]);
        setTab("routes");
        switchWorkspace("view");
      }
      focusPoints(routes.flatMap((r) => r.tracks.flat()));
    }
    setNotice(
      `${editorOnly ? `${routes.length} GPX abiertos solo en el editor; no se han añadido a la biblioteca.` : `${routes.length} GPX importados; originales conservados.`}${errors.length ? " " + errors.join(" ") : ""}`,
    );
    setImporting(false);
  }

  function startDraw() {
    switchWorkspace("edit");
    const e = {
      id: uid(),
      name: `Trazado libre ${data.draft.length + 1}`,
      points: [],
    };
    edit([...data.draft, e]);
    setActive(e.id);
    setPointIndex(0);
    setDrawing(true);
    setEditorMode("edit");
  }
  function changeElement(fn) {
    edit(data.draft.map((e) => (e.id === active ? fn(clone(e)) : e)));
  }
  function selectElement(id, index = 0) {
    cancelRouting();
    const element = data.draft.find((e) => e.id === id);
    setMergeSelection(element ? [editorRouteKey(element)] : []);
    if (id !== active) {
      setEditorMode("edit");
      setCrop(null);
      setIssues(null);
    }
    if (workspace !== "edit") switchWorkspace("edit");
    setActive(id);
    setPointIndex(index);
  }
  function setTool(mode) {
    cancelRouting();
    setWaypointRequest(null);
    setEditorMode(mode);
    setDrawing(false);
    setCrop(null);
  }
  function selectedEditorKeys() {
    const keys = new Set(data.draft.map(editorRouteKey));
    return mergeSelection.filter((key) => keys.has(key));
  }
  function selectEditorFile(id, additive = false) {
    const element = data.draft.find((e) => e.id === id);
    if (!element) return;
    const key = editorRouteKey(element);
    const previous = selectedEditorKeys();
    selectElement(id);
    setTool(additive ? "view" : "edit");
    setMergeSelection(additive ? toggle(previous, key) : [key]);
    if (!additive) focusPoints(element.points);
  }
  async function mergeEditorRoutes() {
    if (routingJob.current) return;
    const keys = selectedEditorKeys();
    if (keys.length < 2) return;
    const elements = orderedMergeElements(data.draft, keys);
    if (elements.some((e) => e.points.length < 2)) {
      setNotice(
        "Todos los trazados seleccionados deben tener al menos dos puntos.",
      );
      return;
    }
    const needsRoads = elements
      .slice(1)
      .some((e, i) => !sameEndpoint(elements[i].points.at(-1), e.points[0]));
    if (needsRoads && !routingConsent) {
      setNotice(
        "Para conectar los huecos por el camino más corto, activa Seguir caminos en Editar trazado: solo se enviarán sus extremos a BRouter. Después pulsa Unir trazados.",
      );
      return;
    }
    const controller = new AbortController();
    routingJob.current = controller;
    setRoutingBusy(true);
    setEditorMode("view");
    setDrawing(false);
    try {
      const points = await mergeRoutePoints(elements, controller.signal);
      if (controller.signal.aborted || routingJob.current !== controller)
        return;
      const name = elements[0].editorRouteName || elements[0].name;
      const merged = {
        id: uid(),
        editorRouteId: uid(),
        editorRouteName: name,
        name,
        points,
        author: [...new Set(elements.map((element) => element.author).filter(Boolean))].join(", "),
        technicalDifficulty: null,
        physicalDifficulty: null,
        overwriteTarget: null,
        description: [...new Set(elements.map((element) => element.description).filter(Boolean))].join("\n\n"),
        waypoints: copyWaypoints(keys.flatMap((key) => getGroupWaypoints(data.draft, elements.find((element) => editorRouteKey(element) === key).id))),
      };
      const remaining = data.draft.filter(
        (e) => !keys.includes(editorRouteKey(e)),
      );
      const insertion = data.draft
        .slice(0, data.draft.indexOf(elements[0]))
        .filter((e) => !keys.includes(editorRouteKey(e))).length;
      remaining.splice(insertion, 0, merged);
      edit(remaining);
      selectElement(merged.id);
      setTool("view");
      focusPoints(points);
      setNotice(
        "Trazados fusionados en el orden de selección. Puedes deshacer; los originales no cambian.",
      );
    } catch (error) {
      if (!controller.signal.aborted)
        setNotice(`No se ha unido ningún trazado: ${error.message}`);
    } finally {
      if (routingJob.current === controller) {
        routingJob.current = null;
        setRoutingBusy(false);
      }
    }
  }
  function editorCopies(route, linked = true) {
    const editorRouteId = uid();
    const annotations = libraryAnnotations(route);
    return route.tracks.map((points, i) => ({
      id: uid(),
      name: route.name + (route.tracks.length > 1 ? ` · tramo ${i + 1}` : ""),
      points: clone(points),
      description: annotations.description,
      author: route.author || "",
      technicalDifficulty: route.technicalDifficulty ?? null,
      physicalDifficulty: route.physicalDifficulty ?? null,
      overwriteTarget: linked ? { collection: route.kind === "segment" ? "segments" : "routes", id: route.id, revision: route.contentRevision ?? 0 } : null,
      ...(i === 0 ? { waypoints: copyWaypoints(annotations.waypoints) } : {}),
      ...(linked
        ? route.kind === "segment"
          ? { sourceId: route.id }
          : { sourceRouteId: route.id }
        : {}),
      editorRouteId,
      editorRouteName: route.name,
    }));
  }
  async function editRoute(route) {
    try {
      const loaded = await loadLibraryContent(route);
      const current = viewerLibrary(latestData.current).find((entry) => entry.id === route.id);
      if (!current || contentKey(current) !== contentKey(route)) throw new Error("El recorrido ha cambiado. Abre su ficha actual.");
      const copies = editorCopies({ ...loaded, ...current, tracks: loaded.tracks });
      edit((draft) => [...draft, ...copies]);
      selectElement(copies[0].id);
      setTool("edit");
      focusPoints(copies.flatMap((e) => e.points));
      setNotice("Editas una copia completa. El GPX original permanece intacto.");
    } catch (error) {
      setNotice(`No se ha enviado al editor: ${error.message}`);
    }
  }
  function requestWaypoint(point, waypoint) {
    if (routingBusy || !data.draft.some((element) => element.id === active)) return;
    setDrawing(false);
    setWaypointRequest({ point, waypoint, elementId: active });
  }
  function saveWaypoint(waypoint) {
    if (!data.draft.some((element) => element.id === waypointRequest.elementId))
      throw new Error("El trazado ya no está abierto. Cancela y vuelve a seleccionarlo.");
    edit((draft) => upsertGroupWaypoint(draft, waypointRequest.elementId, waypoint));
    setWaypointRequest(null);
    setNotice("Waypoint guardado en la copia del editor. Puedes deshacer.");
  }
  function deleteWaypoint(waypoint) {
    if (!window.confirm(`¿Borrar el waypoint «${waypoint.name || "Waypoint"}» de esta copia?`)) return;
    edit((draft) => removeGroupWaypoint(draft, waypointRequest.elementId, waypoint.id));
    setWaypointRequest(null);
    setNotice("Waypoint eliminado de la copia del editor. Puedes deshacer.");
  }
  function closeEditorRoute(id) {
    const remaining = data.draft.filter(
      (e) => (e.editorRouteId || e.id) !== id,
    );
    edit(remaining);

    setDrawing(false);
    setEditorMode("view");
    if (!remaining.some((e) => e.id === active)) {
      setActive(remaining[0]?.id || null);
      setPointIndex(0);
    }
    setNotice(
      "Ruta cerrada del editor. El original se conserva; puedes deshacer el cierre.",
    );
  }
  function clearEditor() {
    edit([]);
    setActive(null);
    setPointIndex(0);
    setDrawing(false);
    setEditorMode("view");
    setNotice(
      "Mapa limpio. Las rutas y segmentos guardados se conservan en la biblioteca. Puedes deshacer la limpieza.",
    );
  }
  async function routeChange(id, index, point, action, neighbors) {
    if (routingJob.current) return;
    if (!routingConsent) {
      setNotice(
        "Antes de seguir caminos, permite el cálculo con BRouter en las opciones del lápiz, o elige modo libre. No se ha modificado el trazado.",
      );
      return;
    }
    const element = data.draft.find((e) => e.id === id);
    if (!element) return;
    const controller = new AbortController();
    routingJob.current = controller;
    setRoutingBusy(true);
    try {
      const points = await routedEdit(
        element.points,
        index,
        point,
        action,
        neighbors,
        "all-paths",
        controller.signal,
      );
      if (controller.signal.aborted || routingJob.current !== controller)
        return;
      edit(data.draft.map((e) => (e.id === id ? { ...e, points } : e)));
      const target = point || points[Math.min(index, points.length - 1)];
      let selectedIndex = 0;
      points.forEach((p, i) => {
        if (
          Math.hypot(p.lat - target.lat, p.lon - target.lon) <
          Math.hypot(
            points[selectedIndex].lat - target.lat,
            points[selectedIndex].lon - target.lon,
          )
        )
          selectedIndex = i;
      });
      selectElement(id, selectedIndex);
      setNotice(
        "Tramo calculado siguiendo caminos. Puedes deshacer; el original no cambia.",
      );
    } catch (error) {
      if (!controller.signal.aborted)
        setNotice(
          `${error.name === "TimeoutError" ? "El cálculo ha tardado demasiado." : error.message} El trazado anterior se conserva; no se ha sustituido por una recta.`,
        );
    } finally {
      if (routingJob.current === controller) {
        routingJob.current = null;
        setRoutingBusy(false);
      }
    }
  }
  function movePoint(id, index, point, neighbors) {
    if (routing && data.draft.find((e) => e.id === id)?.points.length > 1)
      return routeChange(id, index, point, "move", neighbors);
    edit(
      data.draft.map((e) =>
        e.id === id
          ? { ...e, points: e.points.map((p, i) => (i === index ? point : p)) }
          : e,
      ),
    );
    selectElement(id, index);
  }
  function insertPoint(id, index, point, neighbors) {
    if (routing) return routeChange(id, index, point, "insert", neighbors);
    edit(
      data.draft.map((e) =>
        e.id === id
          ? {
              ...e,
              points: [
                ...e.points.slice(0, index),
                point,
                ...e.points.slice(index),
              ],
            }
          : e,
      ),
    );
    selectElement(id, index);
  }
  function splitElement(id, index, point = null) {
    const position = data.draft.findIndex((e) => e.id === id),
      element = data.draft[position];
    if (!element) return;
    const parts = splitTrace(element.points, index, point);
    if (!parts) {
      setNotice("Elige un lugar intermedio del trazado para dividirlo.");
      return;
    }
    const secondId = uid();
    const secondName = element.name + " · parte 2";
    edit([
      ...data.draft.slice(0, position),
      { ...clone(element), points: parts[0] },
      {
        ...clone(element),
        id: secondId,
        name: secondName,
        editorRouteId: uid(),
        editorRouteName: secondName,
        points: parts[1],
        overwriteTarget: null,
        waypoints: copyWaypoints(getGroupWaypoints(data.draft, id)),
      },
      ...data.draft.slice(position + 1),
    ]);
    selectElement(secondId, 0);
    setEditorMode("edit");
    setDrawing(false);
    setNotice(
      "Corte realizado: la segunda parte es una ruta independiente. Puedes guardarla como ruta o segmento, o cerrarla. El original no cambia.",
    );
  }
  function pointAction(action, id, index, neighbors) {
    const element = data.draft.find((e) => e.id === id);
    if (!element) return;
    selectElement(id, index);
    if (action === "delete") {
      if (element.points.length < 2) return;
      if (routing && index > 0 && index < element.points.length - 1)
        return routeChange(id, index, null, "delete", neighbors);
      edit(
        data.draft.map((e) =>
          e.id === id
            ? { ...e, points: e.points.filter((_, i) => i !== index) }
            : e,
        ),
      );
      setPointIndex(Math.max(0, index - 1));
    } else {
      const previous =
        crop?.id === id ? crop : { start: 0, end: element.points.length - 1 };
      const range =
        action === "crop-start"
          ? {
              start: Math.min(index, element.points.length - 2),
              end: Math.max(previous.end, index + 1),
            }
          : {
              start: Math.min(previous.start, index - 1),
              end: Math.max(1, index),
            };
      setCrop({ id, ...range });
      setEditorMode("crop");
      setDrawing(false);
    }
  }
  function commitSegments(segments, select = false) {
    const snapshot = clone(segments);
    requestOutput("segment", snapshot, snapshot[0]?.name || "Segmento", () =>
      commitSegmentsUnchecked(snapshot, select),
    );
  }
  function commitSegmentsUnchecked(segments, select = false) {
    update((data) => ({ ...data, segments: [...data.segments, ...segments] }));
    if (select) {
      setVisibleRoutes((previous) => [
        ...previous,
        ...segments.map((segment) => segment.id),
      ]);
      setTab("segments");
    }
    setNotice(
      segments.length === 1
        ? `Segmento «${segments[0].name}» guardado. Los originales y el borrador se conservan.`
        : `${segments.length} segmentos guardados. Los originales y el borrador se conservan.`,
    );
  }
  function saveSegment(points, name) {
    const element = data.draft.find((e) => e.id === active);
    const segment = {
      id: uid(),
      name,
      points: clone(points),
      sourceId: element?.sourceId,
      sourceRouteId: element?.sourceRouteId,
      completed: false,
      description: element?.description || "",
      author: element?.author || "",
      technicalDifficulty: element?.technicalDifficulty ?? null,
      physicalDifficulty: element?.physicalDifficulty ?? null,
      waypoints: copyWaypoints(getGroupWaypoints(data.draft, active)),
      createdAt: new Date().toISOString(),
    };
    requestOutput("segment", [segment], name, () =>
      setSegmentRequest({ segments: [segment], select: false }),
    );
  }
  function saveEditorRoute() {
    const element = data.draft.find((e) => e.id === active);
    if (!element) return;
    const key = element.editorRouteId || element.id;
    const elements = data.draft.filter(
      (e) => (e.editorRouteId || e.id) === key,
    );
    const snapshot = clone(elements);
    const name = element.editorRouteName || element.name;
    requestOutput("route", snapshot, name, () =>
      setRouteRequest({ elements: snapshot, name }),
    );
  }
  async function commitRoute(name) {
    try {
      const xml = exportGPX(routeRequest.elements, name);
      const route = await readGPXFile(
        new File([xml], `${name}.gpx`, { type: "application/gpx+xml" }),
      );
      Object.assign(route, {
        author: routeRequest.elements[0]?.author || "",
        technicalDifficulty: routeRequest.elements[0]?.technicalDifficulty ?? null,
        physicalDifficulty: routeRequest.elements[0]?.physicalDifficulty ?? null,
      });
      const elementIds = routeRequest.elements.map((element) => element.id);
      update((d) => ({ ...d, routes: [...d.routes, route], draft: linkReplacementTarget(d.draft, elementIds, { collection: "routes", id: route.id, revision: 0 }) }));
      setRouteRequest(null);
      setNotice(
        `Ruta «${name}» guardada. El original y las copias del editor se conservan.`,
      );
    } catch (error) {
      setNotice(`No se pudo guardar la ruta: ${error.message}`);
    }
  }

  function overwriteEditorRoute() {
    if (replacing || routingBusy) return;
    const context = replacementContext(data, active);
    if (context.reason) { setNotice(context.reason); return; }
    const snapshot = clone(context.elements);
    const activeId = active;
    requestOutput("replace", snapshot, context.item.name, async () => {
      const current = replacementContext(latestData.current, activeId);
      if (current.reason || current.target.id !== context.target.id || current.target.revision !== context.target.revision) {
        setNotice(current.reason || "El destino ha cambiado. Revisa y vuelve a confirmar.");
        return;
      }
      const kind = context.target.collection === "segments" ? "el segmento" : "la ruta";
      if (!window.confirm(`¿Sobreescribir ${kind} «${current.item.name}»? Se sustituirán su trazado, waypoints y archivo GPX actual. No se conservará una versión anterior. Los demás recorridos no cambiarán.`)) return;
      setReplacing(true);
      try {
        const elements = snapshot.map((element, index) => index === 0 ? { ...element, description: current.item.description ?? element.description } : element);
        const xml = exportGPX(elements, current.item.name);
        const parsed = await readGPXFile(new File([xml], `${current.item.name}.gpx`, { type: "application/gpx+xml" }));
        const next = replaceLibraryRoute(latestData.current, { activeId, target: current.target, parsed, updatedAt: new Date().toISOString() });
        update(() => next);
        setNotice(`«${current.item.name}» sobrescrito. No se conserva historial del GPX anterior.`);
      } catch (error) {
        setNotice(`No se pudo sobrescribir: ${error.message}`);
      } finally { setReplacing(false); }
    });
  }

  async function importBackup(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      const imported = JSON.parse(await file.text());
      if ([...(imported.routes || []), ...(imported.segments || [])].some((item) => item.contentStored))
        throw new Error("El archivo es un catálogo, no una copia completa. Usa Descargar copia completa para incluir los recorridos.");
      const source = currentWorkspace(
        validateWorkspace(imported),
      );
      const idMap = new Map(
        [...source.routes, ...source.segments].map((e) => [e.id, uid()]),
      );
      const editorIds = new Map();
      const waypointIds = new Map();
      const copy = (e) => {
        if (e.editorRouteId && !editorIds.has(e.editorRouteId))
          editorIds.set(e.editorRouteId, uid());
        const group = editorRouteKey(e);
        if (!waypointIds.has(group)) waypointIds.set(group, new Map());
        const ids = waypointIds.get(group);
        const waypoints = e.waypoints?.map((waypoint) => {
          if (!ids.has(waypoint.id)) ids.set(waypoint.id, uid());
          return { ...waypoint, id: ids.get(waypoint.id) };
        });
        return {
          ...clone(e),
          ...(waypoints ? { waypoints } : {}),
          ...(e.overwriteTarget !== undefined ? { overwriteTarget: e.overwriteTarget && idMap.has(e.overwriteTarget.id) ? { ...e.overwriteTarget, id: idMap.get(e.overwriteTarget.id) } : null } : {}),
          id: uid(),
          sourceId: idMap.get(e.sourceId) || e.sourceId,
          sourceRouteId: idMap.get(e.sourceRouteId) || e.sourceRouteId,
          editorRouteId: editorIds.get(e.editorRouteId),
        };
      };
      const routes = source.routes.map((r) => ({ ...r, id: idMap.get(r.id) }));
      const segments = source.segments.map((s) => ({
        ...s,
        id: idMap.get(s.id),
        sourceRouteId: idMap.get(s.sourceRouteId) || s.sourceRouteId,
      }));

      const restored = source.draft.map(copy);
      if (restored.length) edit([...data.draft, ...restored]);
      update((d) => ({
        ...d,
        routes: [...d.routes, ...routes],
        segments: [...d.segments, ...segments],
        projects: [],
      }));
      setNotice(
        "Copia añadida sin borrar ni reemplazar datos actuales. Los trazados recuperados están abiertos en el editor.",
      );
      if (restored.length) {
        switchWorkspace("edit");
        selectElement(restored[0].id);
        focusPoints(restored.flatMap((element) => element.points));
      }
      setTab("routes");
    } catch (e) {
      setNotice(`No se ha importado la copia: ${e.message}`);
    }
  }
  useEffect(() => {
    if (workspace !== "edit" || !data) return;
    if (!data.draft.some((e) => e.id === active)) {
      setActive(data.draft[0]?.id || null);
      setPointIndex(0);
    }
  }, [data, workspace, active]);
  if (fatal)
    return (
      <main className="startup">
        <h1>TudaGPX</h1>
        <p role="alert">{fatal}</p>
      </main>
    );
  if (!data) return <main className="startup">Abriendo TudaGPX…</main>;
  const activeElement = data.draft.find((e) => e.id === active);
  const replacement = replacementContext(data, active);
  const detailBase = libraryItems.find((item) => item.id === detailId);
  const detailItem = detailSource && { ...detailSource, ...detailAnnotations };
  const detailMapItem = detailItem && { ...detailItem, viewerColor: colors[libraryItems.indexOf(detailBase) % colors.length] };
  const mapData = workspace === "view" && detailItem
    ? { ...data, routes: detailItem.kind === "route" ? [detailMapItem] : [], segments: detailItem.kind === "segment" ? [detailMapItem] : [] }
    : { ...data, routes: displayItems.filter((item) => item.kind === "route"), segments: displayItems.filter((item) => item.kind === "segment") };
  const cropRange =
    crop?.id === active
      ? crop
      : { start: 0, end: Math.max(0, (activeElement?.points.length || 1) - 1) };
  const exportDraft = () => {
    try {
      const xml = exportGPX(data.draft, data.draftName);
      parseGPX(xml);
      download(xml, "TudaGPX-ruta.gpx");
      setNotice(
        "GPX exportado. Los tramos se mantienen separados: no se han añadido conexiones.",
      );
      setIssues(null);
    } catch (e) {
      setNotice(e.message);
    }
  };
  return (
    <div
      className={`local-app dock-interface ${workspace === "view" ? "viewer-library-fixed" : "editor-full-map panel-hidden"}`}
    >
      <header className="topbar">
        <div className="brand">
          <span className="brand-icon">⌁</span>
          <div>
            <h1>
              Tuda<span>GPX</span>
            </h1>
            <small>Tu próxima ruta empieza aquí</small>
          </div>
        </div>
        <nav
          className="workspace-tabs"
          role="tablist"
          aria-label="Espacio de trabajo"
        >
          {[
            ["view", "Ver rutas"],
            ["edit", "Editar"],
          ].map(([value, label]) => (
            <button
              key={value}
              role="tab"
              id={`workspace-tab-${value}`}
              aria-selected={workspace === value}
              aria-controls="workspace-panel"
              tabIndex={workspace === value ? 0 : -1}
              onClick={() => switchWorkspace(value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  e.preventDefault();
                  const next = value === "view" ? "edit" : "view";
                  switchWorkspace(next);
                  document.getElementById(`workspace-tab-${next}`).focus();
                }
              }}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="local-status">
          <i />{" "}
          {cloudEnabled
            ? "Neon · privado"
            : routing && routingConsent
              ? "Datos locales · cálculo externo"
              : "Solo local · privado"}{" "}
          <span>{saved}</span>
        </div>
        <BackupMenu
          onBackup={downloadBackup}
          onRestore={() => backupInput.current.click()}
        />
        {onLogout && (
          <button onClick={onLogout} title="Cerrar sesión privada">
            Salir
          </button>
        )}
        <button
          className="primary"
          disabled={importing}
          onClick={() => fileInput.current.click()}
        >
          {importing ? "Importando…" : "+ Importar GPX"}
        </button>
      </header>
      <input
        hidden
        ref={fileInput}
        type="file"
        accept=".gpx,application/gpx+xml"
        multiple
        onChange={importFiles}
      />
      <input
        hidden
        ref={backupInput}
        type="file"
        accept=".json"
        onChange={importBackup}
      />
      <div
        className="workbench"
        id="workspace-panel"
        role="tabpanel"
        aria-labelledby={`workspace-tab-${workspace}`}
      >
        {workspace === "view" && (
          detailItem ? <RouteDetails
            key={detailItem.id}
            item={detailItem}
            onBack={() => closeDetails()}
            onSave={(metadata) => saveItemMetadata(detailItem, metadata)}
            onSend={editRoute}

            onDelete={(item) => deleteItem(item.kind === "segment" ? "segments" : "routes", item)}
            onDownload={downloadLibraryItem}
          /> : <ViewerLibrary
            items={libraryItems}
            tab={tab}
            onTab={setTab}
            filters={routeFilters}
            onFilters={setRouteFilters}
            bounds={bounds}
            visible={visibleRoutes}
            onToggle={(id) => setVisibleRoutes((ids) => toggle(ids, id))}

            onOpenDetails={openDetails}
            order={libraryOrders[tab]}
            onOrder={changeLibraryOrder}
          />
        )}
        <main className="map-area">
          <WorkspaceMap
            data={mapData}
            onSendRoute={editRoute}
            viewing={workspace === "view"}
            visibleRoutes={workspace === "view" && detailItem ? [detailItem.id] : visibleRoutes}
            onToggleRoute={(id) => { if (!detailItem) setVisibleRoutes((routes) => toggle(routes, id)); }}
            onDropFiles={(files) =>
              importRouteFiles(files, workspace === "edit")
            }
            importing={importing}
            onCenterSelection={() =>
              focusLibraryItems(
                (detailItem ? [detailItem] : libraryItems)
                  .filter((item) => detailItem || visibleRoutes.includes(item.id)),
              )
            }
            onBounds={setBounds}
            bounds={bounds}
            drawing={drawing}
            onDraw={(p) => {
              if (!activeElement) {
                const e = {
                  id: uid(),
                  name: `Trazado libre ${data.draft.length + 1}`,
                  points: [p],
                };
                edit([...data.draft, e]);
                selectElement(e.id);
                return;
              }
              if (routing && activeElement.points.length) {
                routeChange(active, activeElement.points.length, p, "append");
                return;
              }
              edit(
                data.draft.map((e) =>
                  e.id === active ? { ...e, points: [...e.points, p] } : e,
                ),
              );
              setPointIndex(activeElement?.points.length || 0);
            }}
            focus={focus}
            active={active}
            pointIndex={Math.min(
              pointIndex,
              Math.max(0, (activeElement?.points.length || 1) - 1),
            )}
            onSelect={selectElement}
            onMove={movePoint}
            editing={workspace === "edit" && issues === null}

            routingBusy={routingBusy || replacing}
            mode={editorMode}
            onAddWaypoint={(point) => requestWaypoint(point)}
            onEditWaypoint={(waypoint) => requestWaypoint(waypoint, waypoint)}
            crop={cropRange}
            onInsert={insertPoint}
            onPointAction={pointAction}
            onSplit={splitElement}
            tools={{
              routing,
              onRouting: changeRouting,
              routingConsent,
              onConsent: () => setRoutingConsent(true),
              onRevokeConsent: () => {
                cancelRouting();
                setRoutingConsent(false);
              },

              routingBusy: routingBusy || replacing,
              onCancelRouting: cancelRouting,
              elements: data.draft,
              active,
              drawing,
              onOpen: () => {
                switchWorkspace("edit");
                const element = activeElement || data.draft[0];
                if (element) selectElement(element.id);

                setIssues(null);
                setTool("edit");
                focusPoints(element?.points || []);
              },
              onMode: setTool,
              mergeSelection: selectedEditorKeys(),
              onSelectFile: selectEditorFile,
              onMerge: mergeEditorRoutes,
              onCloseRoute: closeEditorRoute,
              onActive: (id) => {
                selectElement(id);
                setTool("edit");
                focusPoints(data.draft.find((e) => e.id === id)?.points || []);
              },
              onName: (name) =>
                changeElement((element) => ({ ...element, name })),
              onNew: startDraw,
              onClear: clearEditor,
              canClear: data.draft.length > 0,
              onFinish: () => setTool("view"),
              onExit: () => {
                switchWorkspace("view");
              },
              onUndo: undo,
              onRedo: redo,
              canUndo: !!past.length,
              canRedo: !!future.length,
              onRange: (range) => setCrop({ id: active, ...range }),
              onCrop: () => {
                changeElement((e) => ({
                  ...e,
                  points: e.points.slice(cropRange.start, cropRange.end + 1),
                }));
                setEditorMode("edit");
                setPointIndex(0);
              },
              onSaveSelection: () =>
                saveSegment(
                  activeElement.points.slice(
                    cropRange.start,
                    cropRange.end + 1,
                  ),
                  `${activeElement.name} · segmento`,
                ),
              onSaveSegment: () =>
                activeElement &&
                saveSegment(activeElement.points, activeElement.name),
              onSaveRoute: saveEditorRoute,
              onOverwrite: overwriteEditorRoute,
              canOverwrite: !replacement.reason,
              overwriteReason: replacement.reason,
              onExport: () =>
                requestOutput(
                  "export",
                  clone(data.draft),
                  data.draftName,
                  exportDraft,
                  true,
                ),
              onReverse: () =>
                changeElement((e) => ({
                  ...e,
                  points: [...e.points].reverse(),
                })),
              onCenter: () => focusPoints(activeElement?.points || []),
            }}
            issues={issues}
          />
        </main>
      </div>
      {notice && (
        <div className="notice" role="status">
          <span>{notice}</span>
          <button aria-label="Cerrar aviso" onClick={() => setNotice("")}>
            ×
          </button>
        </div>
      )}
      {waypointRequest && <WaypointDialog request={waypointRequest} onSave={saveWaypoint} onCancel={() => setWaypointRequest(null)} onDelete={deleteWaypoint} />}
      {routeRequest && (
        <SegmentNameDialog
          kind="route"
          segments={[{ id: "new-route", name: routeRequest.name }]}
          onCancel={() => setRouteRequest(null)}
          onSave={(entries) => commitRoute(entries[0].name)}
        />
      )}
      {segmentRequest && (
        <SegmentNameDialog
          segments={segmentRequest.segments}
          onCancel={() => setSegmentRequest(null)}
          onSave={(segments) => {
            commitSegments(segments, segmentRequest.select);
            setSegmentRequest(null);
          }}
        />
      )}
      {issues !== null && (
        <div
          className="review-panel"
          role="dialog"
          aria-modal="false"
          aria-label="Revisión GPX"
        >
          <div className="section-heading">
            <h2>
              Revisión antes de{" "}
              {outputRequest?.kind === "export" ? "exportar" : "guardar"}
            </h2>
            <button
              aria-label="Cerrar revisión"
              onClick={() => setIssues(null)}
            >
              ×
            </button>
          </div>
          <p>
            No cambiamos tu trazado. Cada elemento se exporta como un tramo GPX
            separado, sin unir huecos.
          </p>
          {!issues.length ? (
            <p className="ok">Sin incidencias en las comprobaciones básicas.</p>
          ) : (
            <ul>
              {issues.map((issue, i) => (
                <li key={i}>
                  <span>
                    {issue.blocking ? "Error: " : "Aviso: "}
                    {issue.message}
                  </span>
                  {issue.point && (
                    <button onClick={() => focusPoints([issue.point])}>
                      Ver
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="hint">
            Se comprueban coordenadas, huecos entre elementos (más de 30 m),
            elevaciones y aristas idénticas. El orden y sentido requieren tu
            revisión visual. No se detectan aún todos los solapamientos
            parciales.
          </p>
          {issues.some((i) => !i.blocking) && (
            <label className="accept">
              <input
                type="checkbox"
                checked={accept}
                onChange={(e) => setAccept(e.target.checked)}
              />{" "}
              Acepto las advertencias y conservar los tramos separados.
            </label>
          )}
          <div className="tools">
            <button
              onClick={() => {
                setIssues(null);
              }}
            >
              Volver al editor
            </button>
            <button
              className="primary"
              disabled={
                issues.some((i) => i.blocking) || (issues.length > 0 && !accept)
              }
              onClick={() => {
                const execute = outputRequest?.execute;
                setIssues(null);
                setOutputRequest(null);
                execute?.();
              }}
            >
              {outputRequest?.kind === "route"
                ? "Guardar ruta revisada"
                : outputRequest?.kind === "segment"
                  ? "Guardar segmento revisado"
                  : "Descargar GPX"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
