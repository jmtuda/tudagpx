import { useEffect, useRef, useState } from "react";
import ToolIcon from "./ToolIcon";
import "../backupMenu.css";

export function BackupMenu({ onBackup, onRestore }) {
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const button = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = (event) => { if (!root.current?.contains(event.target)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  return <div ref={root} className="header-backups" onKeyDown={(event) => {
    if (event.key === "Escape") { setOpen(false); button.current.focus(); }
  }}>
    <button ref={button} className="backup-menu-toggle" aria-label="Copias de seguridad" title="Copias de seguridad" aria-expanded={open} aria-controls="header-backup-options" onClick={() => setOpen(!open)}><ToolIcon name="backup" /></button>
    {open && <div id="header-backup-options" className="header-backup-options" role="group" aria-label="Opciones de copia de seguridad">
      <button onClick={() => { onBackup(); setOpen(false); }}>Descargar copia completa</button>
      <button onClick={() => { onRestore(); setOpen(false); }}>Añadir copia de seguridad</button>
    </div>}
  </div>;
}
