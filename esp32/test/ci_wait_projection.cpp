#include <ArduinoJson.h>
#include "esp32/src/state/ci_wait_generated.h"
#include <fstream>
#include <cassert>
int main(int argc, char** argv) {
    assert(argc == 2);
    std::ifstream input(argv[1]); JsonDocument vectors;
    assert(!deserializeJson(vectors, input));
    assert(vectors.is<JsonArray>() && vectors.size() > 0);
    for (auto vector : vectors.as<JsonArray>()) {
        assert(!vector["wait"].isUnbound() && vector["expected"].is<unsigned>());
        assert(CiWaitVisual::fromJsonWait(vector["wait"]) == vector["expected"].as<unsigned>());
    }
}
