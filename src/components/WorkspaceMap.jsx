import { useEffect, useMemo, useRef, useState } from "react";
import {
  MapContainer,
  Polyline,
  CircleMarker,
  Tooltip,
  Popup,
  useMapEvents,
} from "react-leaflet";

import "leaflet/dist/leaflet.css";
import { SelectorMapaBase } from "./MapaBase";
import { colors, inBounds } from "../utils/workspace";
import { DirectTrace } from "./DirectTrace";
import { EditorTools } from "./EditorTools";
import { EditorTraceTabs } from "./EditorTraceTabs";
import { ElevationProfile } from "./ElevationProfile";
import { TraceEndpoints } from "./TraceEndpoints";
import ToolIcon from "./ToolIcon";
import { viewerLibrary } from "../utils/viewerLibrary";
import { editorRouteColors, editorRouteKey } from "../utils/editorRoutes";
import { WaypointLayer } from "./WaypointLayer";
import { libraryAnnotations } from "../utils/libraryAnnotations";
const positions = (points) => points.map((p) => [p.lat, p.lon]);

function Events({ onBounds, drawing, onDraw, focus, crosshair }) {
  const ignoreClickUntil = useRef(0);
  const map = useMapEvents({
    "editor:drag": () => {
      ignoreClickUntil.current = performance.now() + 500;
    },
    moveend() {
      report();
    },
    click(e) {
      if (
        e.originalEvent?.target?.closest?.("button, input, select, textarea, a")
      )
        return;
      if (drawing && performance.now() > ignoreClickUntil.current) {
        const p = e.latlng.wrap();
        onDraw({ lat: p.lat, lon: p.lng, ele: null });
      }
    },
  });
  function report() {
    const b = map.getBounds();
    onBounds({
      south: b.getSouth(),
      north: b.getNorth(),
      west: b.getWest(),
      east: b.getEast(),
    });
  }
  useEffect(() => {
    const b = map.getBounds();
    onBounds({
      south: b.getSouth(),
      north: b.getNorth(),
      west: b.getWest(),
      east: b.getEast(),
    });
  }, [map, onBounds]);
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ animate: false, debounceMoveend: true });
    });
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [map]);
  useEffect(() => {
    if (focus?.bounds) {
      const b = focus.bounds;
      map.fitBounds([[b.south, b.west], [b.north, b.east]], { animate: false });
    } else if (focus?.points?.length)
      map.fitBounds(positions(focus.points), {
        animate: false,
        padding: [55, 55],
        maxZoom: 15,
      });
  }, [focus, map]);
  useEffect(() => {
    map.getContainer().style.cursor = drawing || crosshair ? "crosshair" : "";
  }, [drawing, crosshair, map]);
  return null;
}

function ViewerRoute({ route, selected, color, onClick }) {
  const line = useRef(null);
  const routePositions = useMemo(() => route.tracks.map(positions), [route.tracks]);
  useEffect(() => {
    const path = line.current?.getElement();
    path?.setAttribute("data-route-id", route.id);
    path?.classList.toggle("viewer-route", selected);
    path?.classList.toggle("viewer-route-selected", selected);
    path?.classList.toggle("viewer-route-reference", !selected);
    // React's list order does not reorder Leaflet's existing SVG paths.
    // Keep inactive references below selected traces after every toggle/mount.
    if (selected) line.current?.bringToFront();
    else line.current?.bringToBack();
  }, [selected, route.id]);
  return (
    <Polyline
      ref={line}
      bubblingMouseEvents={false}
      positions={routePositions}
      className={
        selected
          ? "viewer-route viewer-route-selected"
          : "viewer-route-reference"
      }
      pathOptions={{
        color: selected ? color : "#c1cbd0",
        weight: selected ? 6 : 4,
        opacity: selected ? 1 : 0.5,
      }}
      eventHandlers={{ click: onClick }}
    >
      <Tooltip>{route.name}</Tooltip>
    </Polyline>
  );
}

export function WorkspaceMap({
  data,
  viewing = false,

  visibleRoutes,
  onToggleRoute,
  onSendRoute,
  onCenterSelection,
  onDropFiles,
  importing,
  bounds,

  onBounds,

  drawing,
  onDraw,
  focus,
  active,
  pointIndex,
  onSelect,
  onMove,
  editing,
  routingBusy,
  mode,
  crop,
  onInsert,
  onPointAction,
  onSplit,
  onAddWaypoint,
  onEditWaypoint,
  tools,
  issues,
}) {
  const [tileError, setTileError] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [profileMinimized, setProfileMinimized] = useState(false);
  const [profileHover, setProfileHover] = useState(null);
  const [routePopup, setRoutePopup] = useState(null);
  useEffect(() => {
    setRoutePopup(null);
    setProfileHover(null);
  }, [viewing]);
  const items = useMemo(
    () => viewerLibrary({ routes: data.routes, segments: data.segments }),
    [data.routes, data.segments],
  );
  const popupRoute =
    viewing && items.find((route) => route.id === routePopup?.id);
  const waypointRoutes = useMemo(() => items
    .filter((route) => visibleRoutes.includes(route.id))
    .map((route) => ({ id: route.id, waypoints: libraryAnnotations(route).waypoints })), [items, visibleRoutes]);
  const routeColors = editorRouteColors(data.draft);
  const profileRoutes = useMemo(
    () =>
      items
        .filter((route) => visibleRoutes.includes(route.id) && (!route.contentStored || route.geometryLoaded))
        .map((route) => ({
          id: route.id,
          name: route.name,
          color: route.viewerColor || colors[items.indexOf(route) % colors.length],
          elements: route.tracks.map((points, index) => ({
            id: `${route.id}-${index}`,
            points,
          })),
        })),
    [items, visibleRoutes],
  );
  return (
    <div
      className="map-shell has-elevation-profile"
      style={{
        "--elevation-height": profileMinimized
          ? "38px"
          : !viewing && mode === "crop"
            ? "210px"
            : "176px",
      }}
      onDragOver={(event) => {
        if (!Array.from(event.dataTransfer.types).includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = importing ? "none" : "copy";
        setDropping(!importing);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setDropping(false);
      }}
      onDrop={(event) => {
        if (!Array.from(event.dataTransfer.types).includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        setDropping(false);
        if (!importing) onDropFiles(Array.from(event.dataTransfer.files));
      }}
    >
      {dropping && (
        <div className="map-drop-hint" role="status">
          {viewing
            ? "Suelta uno o varios archivos GPX para importarlos"
            : "Suelta uno o varios archivos GPX para abrirlos solo en el editor"}
        </div>
      )}
      <MapContainer
        center={[40.752, -3.984]}
        zoom={13}
        className="workspace-map"
        doubleClickZoom={!editing && !drawing}
      >
        <SelectorMapaBase onTileError={setTileError} />
        <Events
          onBounds={onBounds}
          drawing={editing && mode === "edit" && !routingBusy}
          onDraw={onDraw}
          focus={focus}
          crosshair={!viewing && editing && mode === "waypoint" && !routingBusy}
        />
        {viewing ? waypointRoutes.map((route) => <WaypointLayer key={route.id} readOnly waypoints={route.waypoints} />)
          : <WaypointLayer elements={data.draft} active={active} adding={editing && mode === "waypoint" && !routingBusy} onAdd={onAddWaypoint} onEdit={onEditWaypoint} readOnly={!editing || routingBusy} />}
        {items
          .filter(
            (r) =>
              viewing &&
              (visibleRoutes.includes(r.id) ||
                r.tracks.some((points) => inBounds(points, bounds))),
          )
          .map((r) => (
            <ViewerRoute
              key={r.id}
              route={r}
              selected={visibleRoutes.includes(r.id)}
              color={r.viewerColor || colors[items.indexOf(r) % colors.length]}
              onClick={(event) => {
                onToggleRoute(r.id);
                setRoutePopup({ id: r.id, position: event.latlng });
              }}
            />
          ))}
        {popupRoute && (
          <Popup
            position={routePopup.position}
            eventHandlers={{ remove: () => setRoutePopup(null) }}
          >
            <div className="viewer-route-popup">
              <strong>{popupRoute.name}</strong>
              <button
                type="button"
                disabled={!onSendRoute}
                onClick={() => {
                  setRoutePopup(null);
                  onSendRoute?.(popupRoute);
                }}
              >
                Enviar al editor
              </button>
              <small>Abre una copia; el original se conserva.</small>
            </div>
          </Popup>
        )}
        {profileHover?.viewing === viewing &&
          profileHover?.active === active &&
          profileHover?.draft === data.draft &&
          (viewing
            ? profileHover.routes === profileRoutes
            : profileHover.crop === crop && profileHover.mode === mode) &&
          profileHover.point && (
            <CircleMarker
              className="elevation-map-marker"
              center={[profileHover.point.lat, profileHover.point.lon]}
              radius={7}
              interactive={false}
              pathOptions={{
                color: "#fff",
                fillColor: profileHover.color || "#007d77",
                fillOpacity: 1,
                weight: 3,
              }}
            />
          )}

        {!viewing &&
          data.draft.map((e) => (
            <DirectTrace
              key={e.id}
              element={e}
              color={routeColors.get(editorRouteKey(e))}
              active={e.id === active}
              showDirection={
                tools.mergeSelection?.length
                  ? tools.mergeSelection.includes(editorRouteKey(e))
                  : e.id === active
              }
              editing={editing}
              busy={routingBusy}
              mode={mode}
              pointIndex={e.id === active ? pointIndex : 0}
              crop={e.id === active ? crop : null}
              onSelect={onSelect}
              onMove={onMove}
              onInsert={onInsert}
              onAction={onPointAction}
              onSplit={onSplit}
            />
          ))}
        {viewing &&
          items
            .filter((r) => visibleRoutes.includes(r.id))
            .flatMap((route) =>
              route.tracks.map((points, i) => (
                <TraceEndpoints
                  key={`${route.id}-${i}`}
                  points={points}
                  name={`${route.name} · tramo ${i + 1}`}
                />
              )),
            )}

        {issues
          ?.filter((i) => i.point)
          .map((issue, i) => (
            <CircleMarker
              key={i}
              center={[issue.point.lat, issue.point.lon]}
              radius={10}
              pathOptions={{ color: "#c93434", weight: 3, fillOpacity: 0.3 }}
            >
              <Tooltip>{issue.message}</Tooltip>
            </CircleMarker>
          ))}
      </MapContainer>
      {viewing && (
        <button
          className="center-view-selection"
          type="button"
          aria-label="Centrar vista en la selección"
          title="Centrar vista en la selección"
          disabled={!visibleRoutes.length}
          onClick={onCenterSelection}
        >
          <ToolIcon name="center" />
        </button>
      )}
      {!viewing && (
        <EditorTools {...tools} editing={editing} mode={mode} range={crop} />
      )}
      {!viewing && (
        <EditorTraceTabs
          elements={data.draft}
          active={active}
          onSelect={tools.onSelectFile}
          selection={tools.mergeSelection}
          onClose={tools.onCloseRoute}
        />
      )}
      <ElevationProfile
        elements={data.draft}
        active={active}
        routes={viewing ? profileRoutes : undefined}
        mode={mode}
        crop={crop}
        onRange={tools?.onRange}
        minimized={profileMinimized}
        onToggle={() => setProfileMinimized((value) => !value)}
        onHover={(point, color) =>
          setProfileHover({
            point,
            color,
            viewing,
            active,
            crop,
            mode,
            routes: profileRoutes,
            draft: data.draft,
          })
        }
      />
      {tileError && (
        <div role="status" className="tile-warning">
          No se han podido cargar algunas teselas. Comprueba internet o cambia
          de mapa.
        </div>
      )}
    </div>
  );
}
