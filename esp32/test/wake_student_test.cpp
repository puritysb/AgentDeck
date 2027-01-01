#include "../src/audio/wake_observer.h"
#include "../src/audio/wake_gate.h"
#include <cassert>
#include <cstdio>
using namespace WakeWord;
static_assert(sizeof(Observer)+sizeof(Student)<=8192);
static_assert(sizeof(Student::Head)==260);

// Feed distinct directions in the real penultimate tensor's layout. Every
// shadow candidate has a base score of exactly zero, even when promoted.
struct Desk {
    Student student;
    Gate gate{true};
    uint32_t now=UINT32_MAX-23000;
    int8_t positive[2368],negative[2368];
    Desk() {
        gate.attach(&student);
        memset(positive,-128,sizeof(positive)); memset(negative,-128,sizeof(negative));
        for(unsigned i=0;i<37;i++) {
            positive[i*64+1]=80;
            negative[i*64+2]=80;
        }
    }
    bool frame(float teacher,int8_t* x) {
        now+=20;
        return gate.score(0,now) || gate.observe(teacher,x,now);
    }
    void pause() {
        for(unsigned i=0;i<20;i++) assert(!frame(-50,negative));
    }
    bool proposal() {
        pause();
        return frame(8,positive);
    }
    void background(unsigned n) {
        for(unsigned i=0;i<n;i++) {
            now+=21000;
            pause();
            assert(!frame(-10,negative));
            gate.tick(now+=1600);
        }
    }
    void answer(bool ok=true) {
        gate.submitted(17,now+=2000);
        gate.response(18,true,now+=100);
        assert(gate.pending());
        gate.response(17,ok,now+=100);
        gate.response(17,true,now+=100); // Late duplicates don't count.
        assert(!gate.pending());
    }
    void retry(unsigned delay=2100,bool ok=true) {
        now+=delay;
        for(int i=0;i<4;i++) assert(!gate.score(255,now+=20));
        assert(gate.score(255,now+=20));
        answer(ok);
    }
    void miss() {
        assert(!proposal());
        retry();
    }
    void fit() {
        background(12);
        miss(); miss(); miss();
        assert(student.validating() && !student.active());
    }
    void validate() {
        background(12);
        miss();
        assert(!student.active());
        miss();
        assert(student.active() && student.stats.promoted==1);
    }
};
int main() {
    Desk desk;
    desk.fit();
    Desk reboot;
    assert(reboot.student.restore(*desk.student.checkpoint()));
    assert(!reboot.student.active());
    reboot.validate();
    desk.validate();
    assert(desk.student.stats.retries==5);
    assert(desk.student.stats.calls==0);
    const auto before=desk.gate.retained();
    assert(desk.proposal());
    desk.answer();
    assert(desk.student.stats.calls==1 && desk.student.stats.retries==5);
    assert(desk.gate.retained()==before);
    desk.pause();
    assert(!desk.frame(8,desk.negative)); // independent head veto
    desk.gate.interrupt();
    assert(desk.proposal());
    desk.gate.noSpeech(desk.now+=3500);
    assert(!desk.student.active() && !desk.student.checkpoint() && !desk.proposal());
    assert(desk.student.stats.rollback==1);
    Desk late;
    late.fit(); late.validate();
    assert(late.proposal());
    late.gate.submitted(1,late.now);
    late.gate.tick(late.now+=30000);
    late.gate.response(1,true,late.now);
    assert(!late.student.active());
    assert(reboot.proposal()); reboot.answer(false);
    assert(!reboot.student.active());
    Desk failure;
    failure.fit();
    assert(!failure.proposal());
    failure.gate.tick(failure.now+=10001);
    assert(!failure.student.validating() && failure.student.stats.rejected==1);
    Desk interrupted;
    assert(!interrupted.proposal()); interrupted.retry(200); // same word
    assert(!interrupted.proposal()); interrupted.retry(10001);
    assert(!interrupted.proposal()); interrupted.retry(2000,false);
    assert(!interrupted.proposal()); interrupted.gate.interrupt(); interrupted.retry();
    assert(interrupted.student.stats.retries==0);
    Desk off;
    off.fit(); off.validate(); off.gate.forget();
    assert(!off.student.active() && !off.student.checkpoint() && !off.student.stats.seen);
    Desk expiry;
    expiry.fit(); expiry.validate();
    expiry.gate.tick(expiry.now+=86400000);
    assert(!expiry.student.active());
    Observer observer{};
    int8_t quiet[80]; memset(quiet,-128,sizeof(quiet));
    for(unsigned j=0;j<100;j++) assert(observer.push(quiet)<Student::Evidence);
    observer.reset();
    for(unsigned j=0;j<46;j++) assert(observer.push(quiet)==-1000);
    puts("Independent observer, zero-score retries, prospective fit, mute and rollback PASS");
}
