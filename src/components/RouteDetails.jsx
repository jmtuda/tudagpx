import { useState } from "react";
import { libraryMetrics, libraryMetricsHelp } from "../utils/libraryMetrics.js";
import { RouteDifficulty } from "./RouteDifficulty";

const actionPaths = {
  send: <><path d="M14 4h6v6M20 4l-9 9" /><path d="M10 4H4v16h16v-6" /></>,
  download: <><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5" /></>,
  edit: <><path d="m15 4 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14z" /></>,
  delete: <><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" /></>,
};

function DetailAction({ label, icon, onClick }) {
  return <button type="button" title={label} aria-label={label} onClick={onClick}>
    <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{actionPaths[icon]}</svg>
  </button>;
}

function editableMetadata(item) {
  return {
    name: item.name || "",
    completed: item.completed === true,
    description: item.description || "",
    author: item.author || "",
    technicalDifficulty: item.technicalDifficulty ?? null,
    physicalDifficulty: item.physicalDifficulty ?? null,
  };
}

export function RouteDetails({ item, onBack, onSave, onSend, onDelete, onDownload }) {
  const [editing, setEditing] = useState(false);
  const [metadata, setMetadata] = useState(() => editableMetadata(item));
  const setField = (field, value) => setMetadata((previous) => ({ ...previous, [field]: value }));
  const metrics = libraryMetrics(item);
  return (
    <aside className="sidebar route-details" aria-label="Detalle del recorrido">
      <div className="route-details-content">
        <button className="detail-back" onClick={onBack}>← Volver a la biblioteca</button>
        <p className="detail-kind">{item.kind === "segment" ? "Segmento" : "Ruta"}</p>
        <h2 tabIndex={-1}>{item.name}</h2>
        <p className="detail-metrics" title={libraryMetricsHelp(metrics)}>{metrics.km.toFixed(2)} km · ↗ {metrics.ascent} m subida</p>
        <div className="detail-status-actions">
          <span className={`completion-badge ${item.completed ? "is-completed" : ""}`}>
            {item.completed ? "✓ Realizada" : "Pendiente"}
          </span>
          <div className="detail-actions">
            <DetailAction label="Enviar al editor" icon="send" onClick={() => onSend(item)} />
            <DetailAction label="Descargar GPX" icon="download" onClick={() => onDownload(item)} />
            <DetailAction label="Editar datos" icon="edit" onClick={() => { setMetadata(editableMetadata(item)); setEditing(true); }} />
            <DetailAction label="Borrar" icon="delete" onClick={() => onDelete(item)} />
          </div>
        </div>
        {editing ? (
          <form className="route-metadata-form" onSubmit={(event) => {
            event.preventDefault();
            if (!metadata.name.trim()) return;
            onSave({ ...metadata, name: metadata.name.trim() });
            setEditing(false);
          }}>
            <label>Nombre<input required value={metadata.name} onChange={(event) => setField("name", event.target.value)} /></label>
            <label className="completed-field"><input type="checkbox" checked={metadata.completed} onChange={(event) => setField("completed", event.target.checked)} />Realizada</label>
            <div className="description-field"><label htmlFor="route-description-text">Descripción</label><textarea id="route-description-text" rows={7} value={metadata.description} onChange={(event) => setField("description", event.target.value)} placeholder="Describe el recorrido, sus puntos de interés o tus notas…" /></div>
            <label>Autor<input value={metadata.author} onChange={(event) => setField("author", event.target.value)} /></label>
            <RouteDifficulty id="route-technical-difficulty" label="Dificultad técnica" value={metadata.technicalDifficulty} onChange={(value) => setField("technicalDifficulty", value)} />
            <RouteDifficulty id="route-physical-difficulty" label="Dificultad física" value={metadata.physicalDifficulty} onChange={(value) => setField("physicalDifficulty", value)} />
            <div className="tools">
              <button type="button" onClick={() => setEditing(false)}>Cancelar cambios</button>
              <button type="submit" className="primary" disabled={!metadata.name.trim()}>Guardar datos</button>
            </div>
          </form>
        ) : (
          <>
            <p className="detail-author"><strong>Autor:</strong> {item.author || "Sin autor"}</p>
            <div className="detail-difficulties">
              <RouteDifficulty label="Dificultad técnica" value={item.technicalDifficulty} />
              <RouteDifficulty label="Dificultad física" value={item.physicalDifficulty} />
            </div>
            <section className="route-description" aria-label="Descripción del recorrido">
              <h3>Descripción</h3>
              <p>{item.description || "Todavía no hay descripción."}</p>
            </section>
          </>
        )}
        <section className="detail-waypoints" aria-label="Waypoints del recorrido">
          <h3>Waypoints</h3>
          {item.waypoints?.length > 0 ? <ol>{item.waypoints.map((waypoint) => <li key={waypoint.id}><strong>{waypoint.name || "Waypoint sin nombre"}</strong><p>{waypoint.description || "Sin descripción"}</p></li>)}</ol> : <p>Este recorrido no tiene waypoints.</p>}
          <p className="waypoint-editor-note">Para añadir o editar waypoints, usa Enviar al editor. Después puedes guardar una ruta nueva o sobrescribir con confirmación.</p>
        </section>
      </div>
    </aside>
  );
}
