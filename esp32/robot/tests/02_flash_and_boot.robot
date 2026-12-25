*** Settings ***
Documentation       ESP32 firmware flash and boot verification (BDD style).
...                 Requires physical ESP32 device connected via USB.
...                 Uses Test Template to run the same flash→boot→health
...                 scenario across all board variants.
Resource            ../resources/bdd_keywords.robot
Test Teardown       Disconnect Device

*** Test Cases ***
# ── Per-board flash and boot ─────────────────────────────────────

Box 86 Flash And Boot
    [Tags]    flash
    [Template]    Flash And Boot Scenario
    box_86

IPS 3.5 Flash And Boot
    [Tags]    flash
    [Template]    Flash And Boot Scenario
    ips_35

Round AMOLED Flash And Boot
    [Tags]    flash
    [Template]    Flash And Boot Scenario
    round_amoled

Ulanzi TC001 Flash And Boot
    [Tags]    flash
    [Template]    Flash And Boot Scenario
    ulanzi_tc001

# ── Recovery after disconnect ────────────────────────────────────

Box 86 Recovery After Reconnect
    [Template]    Recovery Scenario
    [Tags]    hw    recovery
    box_86

*** Keywords ***
Flash And Boot Scenario
    [Documentation]    Flash firmware, verify boot and hardware health.
    [Arguments]    ${board}
    Skip If    not $ALLOW_FLASH or $TARGET_BOARD != $board    Use run.sh flash <board>
    Get Board Port    ${board}
    Given the "${board}" firmware is built
    And the "${board}" firmware is flashed to the device
    When the ESP32 device "${board}" is connected
    Then the ESP32 device "${board}" is booted
    And the heap should be greater than "100000" bytes
    And the device should still be responsive

Recovery Scenario
    [Documentation]    Verify device survives serial disconnect/reconnect.
    [Arguments]    ${board}
    Given the ESP32 device "${board}" is connected and booted
    When I reconnect after closing the serial port
    Then the device should still be responsive
