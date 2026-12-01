"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { collection, getDocs } from "firebase/firestore";
import { RutaProtegida } from "@/components/RutaProtegida";
import { Encabezado } from "@/components/Encabezado";
import { db } from "@/lib/firebase/client";
import { notaAutomatica } from "@/lib/notasAutomaticas";
import { esOsteoarticular } from "@/lib/regionesEspeciales";
import { crearDocx, type BloqueDoc } from "@/lib/crearDocx";
import type { Modalidad, ParametroFicha, PasoProtocolo, Protocolo } from "@/types/database.types";

/**
 * Exporta los protocolos de RM y TC a un documento de texto (sin imágenes),
 * pensado para estudiar o para pasárselo a una IA.
 * Se puede descargar como Word (.docx o .doc), como texto (.txt) o imprimir / guardar como PDF.
 */

type Bloque = BloqueDoc;

const NOMBRE_MODALIDAD: Record<Modalidad, string> = {
  RM: "RESONANCIA MAGNÉTICA (RM)",
  TC: "TOMOGRAFÍA COMPUTADA (TC)",
  RX: "RAYOS X (RX)",
};

const LEYENDA: string[] = [
  "Este documento reúne los protocolos de Resonancia Magnética (RM) y Tomografía Computada (TC) de un servicio de Diagnóstico por Imágenes. Equipos: resonadores GE de 1.5T y 3T, y tomógrafo GE de 64 filas.",
  "Cada protocolo indica: modalidad, región, estudio, indicación, uso de contraste, técnica (secuencias en orden), reconstrucciones, post-proceso y notas.",
  "Marcas que aparecen junto a cada secuencia de la técnica:",
  "[solo con contraste]: la secuencia se hace únicamente si el estudio es con contraste.",
  "[solo sin contraste]: la secuencia se hace únicamente si el estudio es sin contraste.",
  "[después de inyectar]: la secuencia se hace una vez inyectado el contraste. Las que no tienen esta marca se hacen antes de inyectar.",
  "[dinámica]: secuencia dinámica (por ejemplo TRICKS o Lava dinámico), que va enseguida de inyectar el contraste.",
  "[opcional si: X]: la secuencia solo se hace cuando se da la indicación X.",
  "[se omite si: X]: la secuencia se reemplaza (no se hace) cuando se da la indicación X.",
  "[zona: X]: la secuencia pertenece a una zona (por ejemplo cervical, dorsal o lumbar) y se omite si esa zona no se estudia.",
  "[solo 1.5T] o [solo 3T]: la secuencia se hace solo en ese resonador. Si no tiene esta marca, se hace en ambos.",
  "Los parámetros de TC (espesor, intervalo, filtro, ventana, etc.) figuran en la ficha de adquisición y en las reconstrucciones.",
];

function limpiar(t: string | null | undefined): string {
  return (t ?? "").replace(/\s+\n/g, "\n").trim();
}

function marcasDe(p: PasoProtocolo): string[] {
  const m: string[] = [];
  if (p.soloConContraste) m.push("solo con contraste");
  if (p.soloSinContraste) m.push("solo sin contraste");
  if (p.despuesDeInyeccion) m.push("después de inyectar");
  if (p.dinamico) m.push("dinámica");
  if (p.condicionOpcional) m.push(`opcional si: ${p.condicionOpcional}`);
  if (p.ocultarConCondicion) m.push(`se omite si: ${p.ocultarConCondicion}`);
  if (p.zona) m.push(`zona: ${p.zona}`);
  if (p.equipo) m.push(`solo ${p.equipo}`);
  return m;
}

function textoParametros(lista: ParametroFicha[] | undefined): string {
  return (lista ?? []).map((x) => `${x.etiqueta}: ${x.valor}`).join(" · ");
}

function protocoloABloques(p: Protocolo): Bloque[] {
  const b: Bloque[] = [];
  b.push({ t: "h3", texto: `${p.patologia}` });

  const datos: string[] = [`Región: ${p.region}`];
  if (p.subregion) datos.push(`Subregión: ${p.subregion}`);
  if (p.soloEquipo) datos.push(`Se hace SOLO en el resonador ${p.soloEquipo}`);
  b.push({ t: "p", texto: datos.join(" · ") });

  if (limpiar(p.indicacion)) b.push({ t: "p", texto: `Indicación: ${limpiar(p.indicacion)}` });

  if (p.usaContraste) {
    const detalle = limpiar(p.detalleContraste) || "Este estudio requiere contraste.";
    b.push({ t: "p", texto: `Contraste: ${detalle}` });
    if (esOsteoarticular(p.region, p.patologia)) {
      b.push({
        t: "p",
        texto:
          "Aviso con contraste: hablar con el residente para ver en qué plano realizar las secuencias sin y con contraste.",
      });
    }
  } else {
    b.push({ t: "p", texto: "Contraste: no usa contraste." });
  }

  if (p.pasos?.length) {
    b.push({ t: "p", texto: "Técnica (secuencias en orden):" });
    p.pasos.forEach((paso, i) => {
      const marcas = marcasDe(paso);
      const sufijo = marcas.length ? ` [${marcas.join("] [")}]` : "";
      b.push({ t: "li", texto: `${i + 1}. ${paso.titulo}${sufijo}` });
      const detalle = limpiar(paso.detalle);
      if (detalle) b.push({ t: "p", texto: `   Detalle: ${detalle.replace(/\n+/g, " / ")}` });
      const nota = paso.notaManual || notaAutomatica(paso.titulo);
      if (nota) b.push({ t: "p", texto: `   Nota: ${nota}` });
    });
  }

  if (p.fichaAdquisicion?.length) {
    b.push({ t: "p", texto: `Ficha de adquisición: ${textoParametros(p.fichaAdquisicion)}` });
  }

  if (p.reconstruccionesTC?.length) {
    b.push({ t: "p", texto: "Reconstrucciones:" });
    p.reconstruccionesTC.forEach((r) => {
      const destino = r.destino ? ` (${r.destino})` : "";
      b.push({ t: "li", texto: `${r.titulo}${destino}: ${textoParametros(r.parametros)}` });
    });
  }

  if (p.reconstrucciones?.length) {
    b.push({ t: "p", texto: "Reconstrucciones (otras):" });
    p.reconstrucciones.forEach((r, i) => {
      const detalle = limpiar(r.detalle);
      b.push({ t: "li", texto: `${i + 1}. ${r.titulo}${detalle ? `: ${detalle.replace(/\n+/g, " / ")}` : ""}` });
    });
  }

  if (p.parametrosPorEdad?.length) {
    b.push({ t: "p", texto: "Parámetros por grupo de edad:" });
    p.parametrosPorEdad.forEach((g) => {
      const dist = g.distancia ? ` (distancia ${g.distancia})` : "";
      b.push({ t: "li", texto: `${g.grupo}${dist}` });
      g.valores.forEach((v) => {
        const ang = v.angulacion ? `, angulación ${v.angulacion}` : "";
        b.push({ t: "p", texto: `   ${v.posicion}: ${v.kv} kV, ${v.mas} mAs${ang}` });
      });
    });
  }

  if (limpiar(p.postProceso)) b.push({ t: "p", texto: `Post-proceso: ${limpiar(p.postProceso)}` });
  if (limpiar(p.avisoImportante)) b.push({ t: "p", texto: `AVISO IMPORTANTE: ${limpiar(p.avisoImportante)}` });
  if (limpiar(p.notas)) b.push({ t: "p", texto: `Notas: ${limpiar(p.notas)}` });

  return b;
}

function escaparHtml(t: string) {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function bloquesATexto(bloques: Bloque[]): string {
  return bloques
    .map((x) => {
      if (x.t === "h1") return `\n${x.texto.toUpperCase()}\n${"=".repeat(Math.min(x.texto.length, 60))}`;
      if (x.t === "h2") return `\n\n${x.texto}\n${"-".repeat(Math.min(x.texto.length, 60))}`;
      if (x.t === "h3") return `\n### ${x.texto}`;
      if (x.t === "li") return `- ${x.texto}`;
      return x.texto;
    })
    .join("\n");
}

function bloquesAHtml(bloques: Bloque[]): string {
  const cuerpo = bloques
    .map((x) => {
      const t = escaparHtml(x.texto);
      if (x.t === "h1") return `<h1>${t}</h1>`;
      if (x.t === "h2") return `<h2>${t}</h2>`;
      if (x.t === "h3") return `<h3>${t}</h3>`;
      if (x.t === "li") return `<p style="margin:2px 0 2px 18px">&bull; ${t}</p>`;
      return `<p style="margin:2px 0">${t.replace(/ {3}/g, "&nbsp;&nbsp;&nbsp;")}</p>`;
    })
    .join("\n");
  return `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"><title>Protocolos RM y TC</title><style>body{font-family:Calibri,Arial,sans-serif;font-size:11pt}h1{font-size:20pt}h2{font-size:15pt;margin-top:22pt;border-bottom:1px solid #999}h3{font-size:12pt;margin-top:14pt}</style></head><body>${cuerpo}</body></html>`;
}

function descargarBlob(nombre: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nombre;
  a.click();
  URL.revokeObjectURL(url);
}

function descargar(nombre: string, contenido: string, tipo: string) {
  const blob = new Blob(["﻿", contenido], { type: tipo });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nombre;
  a.click();
  URL.revokeObjectURL(url);
}

function PanelExportar() {
  const [protocolos, setProtocolos] = useState<Protocolo[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [incluir, setIncluir] = useState<Record<Modalidad, boolean>>({ RM: true, TC: true, RX: false });

  useEffect(() => {
    let activo = true;
    getDocs(collection(db, "protocolos"))
      .then((snap) => {
        if (!activo) return;
        setProtocolos(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Protocolo));
        setCargando(false);
      })
      .catch((err) => {
        if (!activo) return;
        setError(err instanceof Error ? err.message : "Error desconocido");
        setCargando(false);
      });
    return () => {
      activo = false;
    };
  }, []);

  const seleccion = useMemo(
    () =>
      protocolos
        .filter((p) => incluir[p.modalidad])
        .sort(
          (a, b) =>
            a.modalidad.localeCompare(b.modalidad) ||
            a.region.localeCompare(b.region) ||
            a.patologia.localeCompare(b.patologia)
        ),
    [protocolos, incluir]
  );

  const bloques = useMemo<Bloque[]>(() => {
    const b: Bloque[] = [{ t: "h1", texto: "Protocolos de Diagnóstico por Imágenes" }];
    LEYENDA.forEach((l) => b.push({ t: "p", texto: l }));
    let modalidadActual = "";
    let regionActual = "";
    for (const p of seleccion) {
      if (p.modalidad !== modalidadActual) {
        modalidadActual = p.modalidad;
        regionActual = "";
        b.push({ t: "h1", texto: NOMBRE_MODALIDAD[p.modalidad] });
      }
      if (p.region !== regionActual) {
        regionActual = p.region;
        b.push({ t: "h2", texto: `Región: ${p.region}` });
      }
      b.push(...protocoloABloques(p));
    }
    return b;
  }, [seleccion]);

  const conteo = (m: Modalidad) => protocolos.filter((p) => p.modalidad === m).length;
  const fecha = new Date().toISOString().slice(0, 10);

  return (
    <div className="flex h-screen flex-col bg-bg">
      <div className="print:hidden">
        <Encabezado />
      </div>
      <main className="flex-1 overflow-y-auto scrollbar-thin px-6 py-6 print:overflow-visible print:p-0">
        <div className="mx-auto max-w-4xl">
          <div className="print:hidden">
            <Link href="/admin" className="mb-4 inline-block text-xs text-ink-faint hover:text-ink">
              ← Volver al panel
            </Link>
            <h1 className="mb-1 text-lg font-semibold text-ink">Exportar protocolos</h1>
            <p className="mb-4 text-sm text-ink-dim">
              Arma un documento con el texto de los protocolos, sin imágenes. Sirve para estudiar o
              para pasárselo a una IA.
            </p>

            <div className="mb-4 flex flex-wrap items-center gap-4 rounded border border-border bg-surface p-4">
              {(["RM", "TC", "RX"] as Modalidad[]).map((m) => (
                <label key={m} className="flex items-center gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    checked={incluir[m]}
                    onChange={(e) => setIncluir((prev) => ({ ...prev, [m]: e.target.checked }))}
                    className="h-4 w-4 accent-rm"
                  />
                  {m} ({conteo(m)})
                </label>
              ))}
            </div>

            {error && (
              <div className="mb-4 rounded border border-alert-dim bg-alert-dim/10 p-4">
                <p className="text-sm text-alert">Error al cargar protocolos: {error}</p>
              </div>
            )}
            {cargando && <p className="mb-4 font-mono text-sm text-ink-faint">Cargando…</p>}

            <div className="mb-6 flex flex-wrap gap-2">
              <button
                onClick={() => descargarBlob(`protocolos-RM-TC-${fecha}.docx`, crearDocx(bloques))}
                disabled={cargando || seleccion.length === 0}
                className="rounded bg-rm-dim px-4 py-2 text-sm font-medium text-ink hover:bg-rm hover:text-bg disabled:opacity-50"
              >
                ⬇ Descargar Word (.docx)
              </button>
              <button
                onClick={() =>
                  descargar(`protocolos-RM-TC-${fecha}.doc`, bloquesAHtml(bloques), "application/msword")
                }
                disabled={cargando || seleccion.length === 0}
                className="rounded border border-border px-4 py-2 text-sm text-ink hover:border-rm-dim disabled:opacity-50"
              >
                ⬇ Word antiguo (.doc)
              </button>
              <button
                onClick={() =>
                  descargar(`protocolos-RM-TC-${fecha}.txt`, bloquesATexto(bloques), "text/plain;charset=utf-8")
                }
                disabled={cargando || seleccion.length === 0}
                className="rounded border border-border px-4 py-2 text-sm text-ink hover:border-rm-dim disabled:opacity-50"
              >
                ⬇ Descargar texto (.txt)
              </button>
              <button
                onClick={() => window.print()}
                disabled={cargando || seleccion.length === 0}
                className="rounded border border-border px-4 py-2 text-sm text-ink hover:border-rm-dim disabled:opacity-50"
              >
                🖨 Imprimir / guardar como PDF
              </button>
            </div>

            <p className="mb-3 text-xs text-ink-faint">
              {seleccion.length} protocolo(s) incluidos. Vista previa del documento:
            </p>
          </div>

          <article className="rounded border border-border bg-surface p-6 text-sm text-ink print:border-0 print:bg-white print:p-0 print:text-black">
            {bloques.map((x, i) => {
              if (x.t === "h1")
                return (
                  <h2 key={i} className="mt-6 text-xl font-bold first:mt-0 print:break-before-page first:print:break-before-auto">
                    {x.texto}
                  </h2>
                );
              if (x.t === "h2")
                return (
                  <h3 key={i} className="mt-5 border-b border-border text-base font-semibold">
                    {x.texto}
                  </h3>
                );
              if (x.t === "h3")
                return (
                  <h4 key={i} className="mt-4 text-sm font-semibold print:break-after-avoid">
                    {x.texto}
                  </h4>
                );
              if (x.t === "li")
                return (
                  <p key={i} className="ml-4 mt-0.5">
                    • {x.texto}
                  </p>
                );
              return (
                <p key={i} className="mt-0.5 whitespace-pre-wrap">
                  {x.texto}
                </p>
              );
            })}
          </article>
        </div>
      </main>
    </div>
  );
}

export default function ExportarPage() {
  return (
    <RutaProtegida rolRequerido="admin">
      <PanelExportar />
    </RutaProtegida>
  );
}
