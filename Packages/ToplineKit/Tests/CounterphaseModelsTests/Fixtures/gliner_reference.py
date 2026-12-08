"""Reference answers from the Python GLiNER (gliner2-mlx, 4-bit) for the Swift parity test. Synthetic text only.

Run with the prototype's eval venv (tools/nc/README.md), from this folder:

    "$HOME/Library/Application Support/Topline-NC/eval/venv/bin/python" -I gliner_reference.py \
        "$HOME/Library/Application Support/Topline-NC/eval/src/gliner2-mlx" <model dir> \
        gliner-synthetic.jsonl gliner-labels-v1.json gliner-reference.json

<model dir> holds souuzaa/GLiNER2.5-Decide-4bit at revision 6023a32c (config.json, tokenizer.json, model.safetensors).
Writes, per item: the encoded token ids, the top label and probabilities per question, and the warm latency.
"""
import json
import statistics
import sys
import time


def main(loader, model_dir, src, labels_path, dst):
    sys.path.insert(0, loader)
    import gliner2_mlx

    model = gliner2_mlx.load(model_dir)
    questions = json.load(open(labels_path))
    tasks = {q['question']: [l['description'] for l in q['labels']] for q in questions}
    back = {q['question']: {l['description']: l['label'] for l in q['labels']} for q in questions}
    schema = gliner2_mlx.normalize_schema(gliner2_mlx.classification_schema(tasks))
    items = [json.loads(line) for line in open(src, encoding='utf-8')]
    out = []
    for i, it in enumerate(items):
        text = 'From: %s\nSubject: %s\n\n%s' % (it['from'], it['subject'], it['text'])
        ids = model.preprocessor(text, schema).input_ids
        t0 = time.perf_counter()
        p = model.predict(text, tasks)
        ms = (time.perf_counter() - t0) * 1000
        out.append({
            'id': it['id'], 'ids': ids, 'ms': round(ms, 2), 'warm': i > 0,
            'top': {q: back[q][max(p[q], key=p[q].get)] for q in tasks},
            'probs': {q: {back[q][d]: round(v, 5) for d, v in p[q].items()} for q in tasks},
        })
    warm = [r['ms'] for r in out if r['warm']]
    json.dump({'model': 'souuzaa/GLiNER2.5-Decide-4bit@6023a32c', 'warm_median_ms': round(statistics.median(warm), 2),
               'items': out}, open(dst, 'w'), ensure_ascii=False, indent=1)
    print('items', len(out), 'warm median ms', round(statistics.median(warm), 2))


if __name__ == '__main__':
    main(*sys.argv[1:6])
