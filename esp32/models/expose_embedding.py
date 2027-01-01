"""Expose the frozen classifier input for on-panel adaptation. No operator or weight changes."""
from hashlib import sha256
from pathlib import Path
import sys

from ai_edge_litert import schema_py_generated as schema
import flatbuffers

source = Path(sys.argv[1]).read_bytes()
if sha256(source).hexdigest() != "f894827bb0b7579f0b58efdf3c91a9973118480892f5d5397a18c91319c05634":
    raise ValueError("Expected the original Korean microWakeWord export")
model = schema.ModelT.InitFromObj(schema.Model.GetRootAsModel(source, 0))
graph = model.subgraphs[0]
assert list(graph.outputs) == [93] and list(graph.tensors[88].shape) == [1, 2368]
graph.outputs = [93, 88]
builder = flatbuffers.Builder(len(source))
builder.Finish(model.Pack(builder), file_identifier=b"TFL3")
Path(sys.argv[2]).write_bytes(builder.Output())
