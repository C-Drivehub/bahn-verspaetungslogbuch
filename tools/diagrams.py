"""Diagram generator + renderer.

1. Generates 07-data-model.mmd from src/config.js (parquet columns) and src/trainRunQuery.js (run/stop objects).
2. Generates 08-module-dependencies.mmd and a file-level dependency matrix from the imports in src/*.js.
3. Renders every docs/diagrams/src/*.mmd with the Mermaid CLI, embeds Manrope into each SVG.
4. Writes the self-contained overview page docs/diagrams/index.html.
Exits non-zero if a diagram fails to render.
"""
import base64
import html
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / "src"
DIAGRAM_SRC = ROOT / "docs/diagrams/src"
DIAGRAM_SVG = ROOT / "docs/diagrams/svg"
OVERVIEW = ROOT / "docs/diagrams/index.html"
FONT_FILE = ROOT / "node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2"
SHARED_CONSTANTS_MODULE = "config"
GENERATED = {"07", "08"}

THEME = {
    "theme": "base",
    "themeVariables": {
        "fontFamily": "Manrope, Segoe UI, sans-serif", "fontSize": "15px",
        "primaryColor": "#ffffff", "primaryBorderColor": "#2f9a68", "primaryTextColor": "#1b2e24",
        "secondaryColor": "#eef6f1", "tertiaryColor": "#f7fbf8", "lineColor": "#5b7166",
        "clusterBkg": "#f4faf6", "clusterBorder": "#bcd2c3",
        "actorBkg": "#2f9a68", "actorTextColor": "#ffffff", "actorBorder": "#1d6b47",
        "noteBkgColor": "#fff0e3", "noteBorderColor": "#f28a3c",
    },
    "flowchart": {"htmlLabels": False, "curve": "basis"},
}

LAYERS = {
    "ui": ["main", "view", "journeyView", "logbookView"],
    "domain": ["connectionSearch", "trainRunQuery", "router", "realityCheck", "stationSearch", "settings", "claim", "logbook", "clock"],
    "data access": ["dataStore", "parquetColumns", "network"],
}

# Relations that are not visible as code references.
DATA_MODEL_RELATIONS = [
    'INDEX_JSON ||--|{ TRAIN_SHARD_ROW : "days, trainBuckets (trains/DATE/BUCKET)"',
    'INDEX_JSON ||--|{ CONNECTION_ROW : "days, tiles (net/DATE/fv, t_TILE)"',
    'STATION_GROUP ||--|{ STATION_ID : "group"',
    'TRAIN_SHARD_ROW }o--|| STATION_ID : "station = index"',
    'CONNECTION_ROW }o--|| STATION_ID : "dep_station / arr_station = index"',
    'TRAIN_SHARD_ROW }o--|| RUN : "run_id (trip id + start time)"',
    'RUN ||--|{ STOP : "sorted by stop_index"',
]


def header(title):
    return f'---\ntitle: "{title}"\n---\n'


def generate_data_model():
    config = (SRC_DIR / "config.js").read_text()
    block = re.search(r"export const TRAIN_COLUMN = Object\.freeze\(\{(.*?)\}\);", config, re.S).group(1)
    columns = re.findall(r"\w+:\s*'([a-z_]+)'", block)
    connection_block = re.search(r"export const CONNECTION_COLUMN = Object\.freeze\(\{(.*?)\}\);", config, re.S).group(1)
    connection_columns = re.findall(r"\w+:\s*'([a-z_]+)'", connection_block)
    stations_script = (ROOT / "tools/pipeline/stations.py").read_text()
    group_columns = re.findall(r'"(\w+)"', re.search(r'"groupColumns": \[(.*?)\]', stations_script).group(1))
    station_columns = re.findall(r'"(\w+)"', re.search(r'"stationColumns": \[(.*?)\]', stations_script).group(1))
    query = (SRC_DIR / "trainRunQuery.js").read_text()
    stop_block = re.search(r"return \{\n\s+station:(.*?)\n\s+\};", query, re.S).group(0)
    keyed = re.findall(r"(\w+):", stop_block)
    shorthand = [name for line in re.findall(r"^\s*((?:\w+,\s*)+)$", stop_block, re.M) for name in re.findall(r"\w+", line)]
    stop_fields = sorted(set(keyed + shorthand))
    run_block = re.search(r"return \{\n\s+runKey:(.*?)\n\s+\};", query, re.S).group(0)
    run_fields = re.findall(r"^\s+(\w+)[:,]", run_block, re.M)
    script = (ROOT / "tools/pipeline/build_data.py").read_text()
    index_fields = re.findall(r'^\s+"(\w+)":', script[script.index("index = {"):], re.M)
    lines = [header("Data model (generated from code)"), "erDiagram"]
    lines.append("  TRAIN_SHARD_ROW {")
    lines += [f"    field {name}" for name in columns]
    lines.append("  }")
    lines.append("  CONNECTION_ROW {")
    lines += [f"    field {name}" for name in connection_columns]
    lines.append("  }")
    lines.append("  STATION_GROUP {")
    lines += [f"    field {name}" for name in group_columns]
    lines.append("  }")
    lines.append("  STATION_ID {")
    lines += [f"    field {name}" for name in station_columns]
    lines.append("  }")
    lines.append("  INDEX_JSON {")
    lines += [f"    field {name}" for name in index_fields]
    lines.append("  }")
    lines.append("  RUN {")
    lines += [f"    field {name}" for name in run_fields if name != "stops"]
    lines.append("  }")
    lines.append("  STOP {")
    lines += [f"    field {name}" for name in stop_fields]
    lines.append("  }")
    lines += [f"  {relation}" for relation in DATA_MODEL_RELATIONS]
    (DIAGRAM_SRC / "07-data-model.mmd").write_text("\n".join(lines) + "\n")


def module_imports():
    deps = {}
    for path in sorted(SRC_DIR.glob("*.js")):
        names = {}
        for imported, origin in re.findall(r"import\s*\{([^}]*)\}\s*from\s*'([^']+)'", path.read_text()):
            target = Path(origin).stem if origin.startswith(".") else origin
            names[target] = names.get(target, 0) + len([n for n in imported.split(",") if n.strip()])
        deps[path.stem] = names
    return deps


def layer_of(module):
    for layer, members in LAYERS.items():
        if module in members:
            return layer
    return "external library"


def generate_dependencies(deps):
    lines = [header("Module dependencies by layer (generated from code)"), "flowchart TB"]
    externals = sorted({t for names in deps.values() for t in names if t not in deps})
    groups = dict(LAYERS)
    groups["external library"] = externals
    for index, (layer, members) in enumerate(groups.items()):
        lines.append(f'  subgraph L{index}["{layer}"]')
        lines += [f'    {m.replace("-", "_")}["{m}"]' for m in members]
        lines.append("  end")
    for source, targets in deps.items():
        if source == SHARED_CONSTANTS_MODULE:
            continue
        for target, count in targets.items():
            if target == SHARED_CONSTANTS_MODULE:
                continue
            lines.append(f'  {source} -- "{count}" --> {target.replace("-", "_")}')
    lines.append(f'  note["{SHARED_CONSTANTS_MODULE}.js (shared constants) is used by all modules and omitted"]:::note')
    lines.append("  classDef note fill:#fff0e3,stroke:#f28a3c")
    (DIAGRAM_SRC / "08-module-dependencies.mmd").write_text("\n".join(lines) + "\n")


def dependency_matrix(deps):
    modules = sorted(deps)
    head = "".join(f"<th>{html.escape(m)}</th>" for m in modules)
    rows = []
    for source in modules:
        cells = "".join(f"<td>{deps[source].get(target, '') or ''}</td>" for target in modules)
        rows.append(f"<tr><th>{html.escape(source)}</th>{cells}</tr>")
    return (f"<table class='matrix'><thead><tr><th>uses →</th>{head}</tr></thead>"
            f"<tbody>{''.join(rows)}</tbody></table>")


def font_face():
    data = base64.b64encode(FONT_FILE.read_bytes()).decode()
    return ("@font-face{font-family:'Manrope';font-weight:200 800;"
            f"src:url(data:font/woff2;base64,{data}) format('woff2');}}")


def render_all():
    mmdc = shutil.which("mmdc")
    if not mmdc:
        print("NOTE: mmdc (Mermaid CLI) not found – diagrams not rendered.")
        return False
    DIAGRAM_SVG.mkdir(parents=True, exist_ok=True)
    theme_file = ROOT / "tools/mermaid-theme.json"
    theme_file.write_text(json.dumps(THEME, indent=2))
    puppeteer_file = ROOT / "tools/puppeteer.json"
    puppeteer_file.write_text(json.dumps({"args": ["--no-sandbox"]}))
    style = font_face()
    for source in sorted(DIAGRAM_SRC.glob("*.mmd")):
        target = DIAGRAM_SVG / f"{source.stem}.svg"
        result = subprocess.run([mmdc, "-i", str(source), "-o", str(target), "-c", str(theme_file),
                                 "-p", str(puppeteer_file), "-b", "white"], capture_output=True, text=True)
        if result.returncode != 0:
            print(result.stderr)
            sys.exit(f"Diagram failed to render: {source.name}")
        svg = target.read_text()
        target.write_text(svg.replace("<style>", f"<style>{style}", 1))
    return True


def write_overview(deps):
    sections = []
    for source in sorted(DIAGRAM_SRC.glob("*.mmd")):
        title = re.search(r'title:\s*"([^"]+)"', source.read_text()).group(1)
        svg_path = DIAGRAM_SVG / f"{source.stem}.svg"
        kind = "generated from code" if source.stem[:2] in GENERATED else "maintained with every change"
        image = (f"<img alt='{html.escape(title)}' src='data:image/svg+xml;base64,"
                 f"{base64.b64encode(svg_path.read_bytes()).decode()}'>") if svg_path.exists() else "<p>not rendered</p>"
        sections.append(f"<section><h2>{html.escape(title)}</h2><p class='kind'>{kind}</p>{image}</section>")
    page = f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Diagrams – train run viewer</title>
<style>{font_face()}
body{{margin:0;background:#f4faf6;color:#1b2e24;font:15px/1.5 Manrope,'Segoe UI',sans-serif}}
main{{max-width:1040px;margin:0 auto;padding:20px 16px 64px}}
h1{{background:#2f9a68;color:#fff;border-radius:14px;border-bottom:6px solid #f28a3c;padding:16px 20px;font-size:20px}}
section{{background:#fff;border:1px solid #d5e5da;border-radius:10px;padding:14px;margin:16px 0;overflow-x:auto}}
h2{{margin:0;font-size:17px}} .kind{{margin:0 0 8px;font-size:13px;color:#5b7166}}
img{{max-width:100%;height:auto}} .matrix{{border-collapse:collapse;font-size:13px}}
.matrix th,.matrix td{{border:1px solid #d5e5da;padding:4px 8px;text-align:center}}</style></head>
<body><main><h1>Train run viewer – architecture diagrams</h1>
<p>All diagrams: English. 06 shows the states of a planned journey during the reality check.</p>
{''.join(sections)}
<section><h2>Dependency matrix (number of imported names)</h2><p class='kind'>generated from code</p>
{dependency_matrix(deps)}</section></main></body></html>"""
    OVERVIEW.write_text(page)


def main():
    deps = module_imports()
    generate_data_model()
    generate_dependencies(deps)
    render_all()
    write_overview(deps)
    print("diagrams: ok")


if __name__ == "__main__":
    main()
