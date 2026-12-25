"""Select captured roots consistently before any candidate is lifted."""
from contextlib import contextmanager


def select_roots(program, root_callee=None, forced=None):
    by_vm, group_tags = {}, {}
    for key, capture in program.dump.protos.items():
        if capture.get("__factory"):
            continue
        maker = capture.get("__maker")
        if maker is None:
            continue
        name = maker.decode("latin-1") if isinstance(maker, bytes) else str(maker)
        vm = program.vms.get(name)
        info = getattr(vm, "info", {}) if vm is not None else {}
        vmobj = vm.vmobj_of(capture) if vm is not None else capture.get("self")
        if not info.get("curried3") and vmobj is not None and vmobj is not capture.get("self") and "@" in name:
            group = (name.split("@", 1)[0], id(vmobj))
            tag = group_tags.setdefault(group, maker)
        else:
            tag = maker
        by_vm.setdefault(tag, []).append((capture.get("__seq") or 0, key, capture))
    vms = sorted(by_vm.items(), key=lambda item: min(entry[0] for entry in item[1]))
    payload = vms[-1][0] if vms else None
    for _, entries in vms:
        entries.sort(key=lambda entry: (entry[0], entry[1]))
    for wanted in (forced, root_callee):
        if wanted is None:
            continue
        for tag, entries in vms:
            entry = next((entry for entry in entries if str(entry[1]) == str(wanted)), None)
            if entry is not None:
                entries.remove(entry)
                entries.insert(0, entry)
                payload = tag
                vms.sort(key=lambda item: item[0] == payload)
                return vms, payload
    vms.sort(key=lambda item: item[0] == payload)
    return vms, payload


@contextmanager
def report_roots(devirt, capture, path):
    import hashlib
    import json
    import os

    original = devirt._vm_roots
    emitted = False

    def roots(program):
        nonlocal emitted
        groups, payload = original(program)
        if not emitted:
            selected = [str(tag) + ":" + str(entries[0][1]) for tag, entries in groups
                        if tag == payload or os.environ.get("DEVIRT_LOADERS")]
            with open(capture, "rb") as handle:
                digest = hashlib.sha256(handle.read()).hexdigest()
            with open(path, "x", encoding="utf-8", newline="\n") as handle:
                json.dump({"version": 1, "capture_sha256": digest, "roots": selected}, handle)
                handle.write("\n")
            emitted = True
        return groups, payload

    devirt._vm_roots = roots
    try:
        yield
    finally:
        devirt._vm_roots = original
