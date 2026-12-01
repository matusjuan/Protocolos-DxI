/**
 * Genera un archivo .docx real (Word) sin librerías externas.
 * Un .docx es un ZIP con unos pocos XML; acá armamos el ZIP a mano (sin compresión).
 */

export type BloqueDoc =
  | { t: "h1"; texto: string }
  | { t: "h2"; texto: string }
  | { t: "h3"; texto: string }
  | { t: "p"; texto: string }
  | { t: "li"; texto: string };

// ── Utilidades XML ─────────────────────────────────────────────

function esc(t: string): string {
  return t
    // caracteres de control inválidos en XML 1.0
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function run(texto: string, negrita = false): string {
  const partes = texto.split("\n");
  const xml = partes
    .map((parte, i) => `${i > 0 ? "<w:br/>" : ""}<w:t xml:space="preserve">${esc(parte)}</w:t>`)
    .join("");
  return `<w:r>${negrita ? "<w:rPr><w:b/></w:rPr>" : ""}${xml}</w:r>`;
}

function parrafo(b: BloqueDoc): string {
  if (b.t === "h1") return `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run(b.texto)}</w:p>`;
  if (b.t === "h2") return `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>${run(b.texto)}</w:p>`;
  if (b.t === "h3") return `<w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr>${run(b.texto)}</w:p>`;

  if (b.t === "li") {
    return `<w:p><w:pPr><w:spacing w:before="20" w:after="20"/><w:ind w:left="360" w:hanging="200"/></w:pPr>${run("• " + b.texto)}</w:p>`;
  }

  // Párrafo normal. Si empieza con 3+ espacios, va sangrado (son los "Detalle:" / "Nota:").
  const sangrado = /^ {3,}/.test(b.texto);
  const texto = b.texto.replace(/^ +/, "");
  const ppr = `<w:pPr><w:spacing w:before="20" w:after="20"/>${sangrado ? '<w:ind w:left="720"/>' : ""}</w:pPr>`;
  // Etiqueta en negrita: "Indicación: ..." → "Indicación:" en negrita
  const m = /^([^:\n]{1,40}):(\s|$)/.exec(texto);
  if (m) {
    const etiqueta = m[1] + ":";
    const resto = texto.slice(etiqueta.length);
    return `<w:p>${ppr}${run(etiqueta, true)}${resto ? run(resto) : ""}</w:p>`;
  }
  return `<w:p>${ppr}${run(texto)}</w:p>`;
}

// ── ZIP mínimo (método "store", sin compresión) ────────────────

const TABLA_CRC: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(datos: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < datos.length; i++) c = TABLA_CRC[(c ^ datos[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

interface ArchivoZip {
  nombre: string;
  datos: Uint8Array;
}

function crearZip(archivos: ArchivoZip[]): Uint8Array {
  const enc = new TextEncoder();
  const locales: Uint8Array[] = [];
  const centrales: Uint8Array[] = [];
  let offset = 0;

  for (const a of archivos) {
    const nombre = enc.encode(a.nombre);
    const crc = crc32(a.datos);
    const tam = a.datos.length;

    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true); // versión necesaria
    lh.setUint16(6, 0x0800, true); // flags: nombres en UTF-8
    lh.setUint16(8, 0, true); // método: store
    lh.setUint16(10, 0, true); // hora
    lh.setUint16(12, 0x21, true); // fecha (1980-01-01)
    lh.setUint32(14, crc, true);
    lh.setUint32(18, tam, true);
    lh.setUint32(22, tam, true);
    lh.setUint16(26, nombre.length, true);
    lh.setUint16(28, 0, true);

    const local = new Uint8Array(30 + nombre.length + tam);
    local.set(new Uint8Array(lh.buffer), 0);
    local.set(nombre, 30);
    local.set(a.datos, 30 + nombre.length);
    locales.push(local);

    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true); // versión creadora
    ch.setUint16(6, 20, true); // versión necesaria
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, 0, true);
    ch.setUint16(14, 0x21, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, tam, true);
    ch.setUint32(24, tam, true);
    ch.setUint16(28, nombre.length, true);
    ch.setUint16(30, 0, true);
    ch.setUint16(32, 0, true);
    ch.setUint16(34, 0, true);
    ch.setUint16(36, 0, true);
    ch.setUint32(38, 0, true);
    ch.setUint32(42, offset, true);

    const central = new Uint8Array(46 + nombre.length);
    central.set(new Uint8Array(ch.buffer), 0);
    central.set(nombre, 46);
    centrales.push(central);

    offset += local.length;
  }

  const tamCentral = centrales.reduce((s, c) => s + c.length, 0);
  const fin = new DataView(new ArrayBuffer(22));
  fin.setUint32(0, 0x06054b50, true);
  fin.setUint16(8, archivos.length, true);
  fin.setUint16(10, archivos.length, true);
  fin.setUint32(12, tamCentral, true);
  fin.setUint32(16, offset, true);

  const total = offset + tamCentral + 22;
  const salida = new Uint8Array(total);
  let pos = 0;
  for (const l of locales) {
    salida.set(l, pos);
    pos += l.length;
  }
  for (const c of centrales) {
    salida.set(c, pos);
    pos += c.length;
  }
  salida.set(new Uint8Array(fin.buffer), pos);
  return salida;
}

// ── Partes del documento ───────────────────────────────────────

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`;

const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

const DOC_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;

const ESTILOS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="es-AR" w:eastAsia="es-AR" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="60" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="999999"/></w:pBdr><w:spacing w:before="300" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="60"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style></w:styles>`;

function documentoXml(bloques: BloqueDoc[]): string {
  const cuerpo = bloques.map(parrafo).join("");
  const sect =
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr>';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${cuerpo}${sect}</w:body></w:document>`;
}

export function crearDocx(bloques: BloqueDoc[]): Blob {
  const enc = new TextEncoder();
  const zip = crearZip([
    { nombre: "[Content_Types].xml", datos: enc.encode(CONTENT_TYPES) },
    { nombre: "_rels/.rels", datos: enc.encode(RELS) },
    { nombre: "word/document.xml", datos: enc.encode(documentoXml(bloques)) },
    { nombre: "word/styles.xml", datos: enc.encode(ESTILOS) },
    { nombre: "word/_rels/document.xml.rels", datos: enc.encode(DOC_RELS) },
  ]);
  return new Blob([zip as BlobPart], {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
}
