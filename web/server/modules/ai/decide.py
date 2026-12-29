"""Local, offline GLiNER worker. Only JSON lines on stdin/stdout."""
import json
import sys
from gliner2 import AutoExtractor

model = AutoExtractor.from_pretrained("fastino/GLiNER2.5-multi-Decide", local_files_only=True)
for line in sys.stdin:
    request = json.loads(line)
    result = model.classify_text(request["text"], {"priority": request["labels"]}, include_confidence=True)
    print(json.dumps(result["priority"]), flush=True)
