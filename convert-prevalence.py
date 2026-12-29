"""Converts English_Word_Prevalences.xlsx into the prevalence.json read by Minerva.

Usage: python3 convert-prevalence.py [folder containing the xlsx file]
The folder defaults to word_prevalence/, next to this script. See README.md.
"""
import json
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def read_rows(path):
    """Yields each row of the first sheet as {column letter: text}."""
    with zipfile.ZipFile(path) as xlsx:
        strings = ["".join(t.text or "" for t in item.iter(NS + "t"))
                   for item in ET.fromstring(xlsx.read("xl/sharedStrings.xml"))]
        with xlsx.open("xl/worksheets/sheet1.xml") as sheet:
            for _, row in ET.iterparse(sheet):
                if row.tag != NS + "row":
                    continue
                cells = {}
                for cell in row:
                    value = cell.find(NS + "v")
                    if value is not None:
                        column = re.match("[A-Z]+", cell.get("r"))[0]
                        is_string = cell.get("t") == "s"
                        cells[column] = strings[int(value.text)] if is_string else value.text
                yield cells
                row.clear()


def main():
    default = Path(__file__).resolve().parent / "word_prevalence"
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else default
    source = folder / "English_Word_Prevalences.xlsx"
    if not source.exists():
        sys.exit(f"{source} not found. See the README for the download link.")

    rows = read_rows(source)
    columns = {name: letter for letter, name in next(rows).items()}
    word, known = columns["Word"], columns["Pknown"]
    prevalences = {row[word]: round(float(row[known]) * 100) for row in rows}
    with open(folder / "prevalence.json", "w", encoding="utf-8") as f:
        json.dump(prevalences, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{len(prevalences)} words written to {folder / 'prevalence.json'}")


if __name__ == "__main__":
    main()
