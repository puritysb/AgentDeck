"""Build the ESP32-P4 86 application at -O2 without touching the ESP-IDF libraries.

`build_unflags = -Os` also reaches the IDF library rebuild that custom_sdkconfig
triggers on a clean checkout. There CONFIG_COMPILER_OPTIMIZATION_SIZE is still
set and newlib's memcpy.c refuses to compile without -Os (DIG-694). This swaps
the flag in the build environments instead, for project, lib_deps and Arduino
core sources.
"""
from pathlib import Path

Import("env")  # noqa: F821

APP_ROOTS = tuple(
    str(Path(env.subst(p)).resolve())
    for p in ("$PROJECT_SRC_DIR", "$PROJECT_LIBDEPS_DIR",
              env.PioPlatform().get_package_dir("framework-arduinoespressif32"))
)


def optimize_for_speed(build_env, node):
    path = str(Path(node.srcnode().get_abspath()).resolve())
    if any(path.startswith(root + "/") for root in APP_ROOTS):
        # SCons expands flags when it builds, so this also covers the sources
        # that later middlewares swap for patched copies in the same env.
        build_env.Replace(CCFLAGS=["-O2" if f == "-Os" else f for f in build_env.get("CCFLAGS", [])])
    return node


env.AddBuildMiddleware(optimize_for_speed)
