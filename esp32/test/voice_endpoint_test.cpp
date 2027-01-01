#include "../src/audio/voice_endpoint.h"
#include "../src/audio/wake_gate.h"
#include <cassert>
#include <initializer_list>
#include <cstdio>
#include <cstdint>
using E=Audio::VoiceEndpoint;
static void room(E& e,uint16_t rms){for(int i=0;i<128;++i)e.observeNoise(rms);}
using G=WakeWord::Gate;
struct Replay {
    G gate{true};
    uint32_t now=UINT32_MAX-5000;
    bool word(uint8_t score) {
        gate.resetFrames();
        for(int i=0;i<4;++i) {now+=20;assert(!gate.score(score,now));}
        return gate.score(score,now+=20);
    }
    bool dip(uint8_t low=93) {
        gate.resetFrames();
        const uint8_t scores[]={217,217,low,217,217,217};
        for(int i=0;i<5;++i) assert(!gate.score(scores[i],now+=20));
        return gate.score(scores[5],now+=20);
    }
    void answer() {
        gate.submitted(123,now+=2000);
        gate.response(122,true,now+=100);
        assert(gate.pending());
        gate.response(123,true,now+=200);
        assert(!gate.pending());
        gate.response(123,true,now+=100);
        now+=3000;
    }
    void valid() {assert(word(242));answer();}
    void quiet() {
        assert(word(140));
        gate.noSpeech(now+=3600);
        const auto count=gate.retained();
        gate.tick(now+=11999);
        assert(gate.retained()==count);
        gate.tick(++now);
    }
    void miss() {
        assert(!dip());
        now+=2000;
        valid();
    }
    void trainRescue() {
        for(int i=0;i<4;++i) {miss();valid();}
        valid();miss();valid();
        assert(!gate.policy().rescue);
        miss();
        assert(gate.policy().rescue && gate.retained()==12);
    }
};

static void verifyWake() {
    static_assert(sizeof(G::Row)==2 && sizeof(G)<256,"bounded wake replay");
    // Enumerate the six-frame decision boundary in cold and promoted modes.
    // An early baseline crossing always wins. A promoted rescue can add
    // only a single internal dip with five scores at or above 194.
    Replay trained;
    trained.trainRescue();
    const uint8_t levels[]={0,62,93,128,163,194,224,255};
    for(unsigned pattern=0;pattern<(1u<<18);++pattern) {
        G cold(true),warm=trained.gate;
        unsigned run=0,high=0,soft=0;
        bool original=false,ordinary=false,enhanced=false;
        uint8_t first=0,last=0;
        for(unsigned i=0;i<6;++i) {
            const auto score=levels[(pattern>>(3*i))&7];
            if(i==0) first=score;
            last=score;
            run=score>=128?run+1:0;
            original=original || run>=5;
            high+=score>=194;
            soft+=score==93;
            ordinary=ordinary || cold.score(score,trained.now+i*20);
            enhanced=enhanced || warm.score(score,trained.now+i*20);
        }
        assert(original==ordinary);
        assert(enhanced==(original || (first>=194 && last>=194 && high==5 && soft==1)));
    }
    Replay guard;
    for(int i=0;i<5;++i) {guard.quiet();guard.valid();}
    guard.quiet();
    assert(!guard.gate.policy().guard);
    guard.valid();
    assert(guard.gate.policy().guard);
    const uint8_t rising[]={128,217,242,253,255};
    for(auto score:rising) assert(!guard.gate.score(score,guard.now+=20));
    assert(guard.gate.stats().withheld==1);
    // A single utterance with a weak onset followed by saturation must
    // not immediately ring. A new soft request still gets a chance.
    Replay soft=guard;
    for(int i=0;i<25;++i) assert(!soft.gate.score(255,soft.now+=20));
    for(int i=0;i<8;++i) assert(!soft.gate.score(0,soft.now+=20));
    soft.now+=1200;
    for(int i=0;i<4;++i) assert(!soft.gate.score(163,soft.now+=20));
    assert(soft.gate.score(163,soft.now+=20));
    soft.answer();
    assert(soft.gate.stats().possibleMiss==1 && !soft.gate.policy().guard);
    guard.now+=2100;
    guard.valid();
    assert(guard.gate.stats().possibleMiss==1 && guard.gate.stats().rollbacks==1);
    assert(!guard.gate.policy().guard && guard.word(140));
    guard.answer();

    Replay veto;
    for(int i=0;i<5;++i) {veto.quiet();veto.valid();}
    assert(veto.word(128));veto.answer();veto.valid();
    assert(!veto.gate.policy().guard);
    Replay rescued;
    rescued.trainRescue();
    assert(!rescued.dip(62));
    rescued.gate.resetFrames();
    const uint8_t twoDips[]={217,93,217,93,217,217};
    for(auto score:twoDips) assert(!rescued.gate.score(score,rescued.now+=20));
    assert(rescued.dip(93));
    rescued.answer();
    assert(rescued.gate.policy().rescue);
    assert(rescued.dip(93));
    rescued.gate.noSpeech(rescued.now+=3500);
    assert(!rescued.gate.policy().rescue && !rescued.dip());
    assert(rescued.gate.stats().rescued==2 && rescued.gate.stats().rollbacks==1);
    Replay timeout;
    timeout.trainRescue();
    assert(timeout.dip());
    timeout.gate.submitted(21,timeout.now);
    timeout.gate.tick(timeout.now+=30000);
    timeout.gate.response(21,true,timeout.now);
    assert(!timeout.gate.policy().rescue && timeout.gate.stats().unknown==1);

    Replay ambiguous;
    assert(!ambiguous.dip());
    ambiguous.gate.tick(ambiguous.now+=10000);
    for(int i=0;i<6;++i){ambiguous.miss();ambiguous.valid();}
    assert(!ambiguous.gate.policy().rescue && ambiguous.gate.stats().unknown==1);
    Replay interrupted;
    assert(interrupted.word(130));
    interrupted.gate.noSpeech(interrupted.now+=3600);
    interrupted.gate.interrupt();
    interrupted.gate.tick(interrupted.now+=15000);
    assert(!interrupted.gate.stats().possibleFalse);
    assert(!interrupted.dip());
    interrupted.valid(); // Later frames of the same word, not a retry.
    assert(!interrupted.gate.stats().possibleMiss);
    assert(!interrupted.dip());
    interrupted.now+=2000;
    assert(interrupted.word(242));
    interrupted.gate.submitted(23,interrupted.now);
    interrupted.gate.response(23,false,interrupted.now);
    assert(!interrupted.gate.stats().possibleMiss && !interrupted.gate.stats().possibleFalse);

    Replay faint;
    for(int i=0;i<4;++i) {
        for(auto score:{93,128,93}) assert(!faint.gate.score(score,faint.now+=20));
        if(i==1) faint.gate.interrupt();
        faint.now+=i==2?10000:i==3?0:2000;
        faint.valid();
    }
    assert(faint.gate.stats().faintRetries==1 && faint.gate.stats().confirmed==4);
    assert(faint.gate.retained()==4 && !faint.gate.stats().possibleMiss);
    Replay stored;
    stored.trainRescue();
    Replay boot;
    const G::Row bad{G::Shape::Strong,G::Outcome::Retry};
    assert(!boot.gate.restore(&bad,1));
    assert(boot.gate.restore(stored.gate.rows(),stored.gate.retained()));
    assert(!boot.gate.policy().rescue && !boot.gate.pending());
    boot.valid();
    assert(boot.gate.policy().rescue);
    boot.gate.tick(boot.now+=86400000u);
    assert(!boot.gate.policy().rescue);
    for(int i=0;i<40;++i) boot.valid();
    assert(boot.gate.retained()==32 && !boot.gate.policy().rescue);
    boot.gate.forget();
    assert(!boot.gate.retained() && !boot.gate.stats().confirmed);
    puts("Wake gate: proxy labels, withheld retries, validation, single dip, expiry and rollback PASS");
}

int main(){
    verifyWake();
    E e;room(e,900);
    for(int i=0;i<60;++i)e.observeNoise(5000);
    e.begin(0);assert(e.noise()==900);
    // Even a delayed cue and echo cannot create a command after a wake alone.
    for(uint32_t t=0;t<800;t+=16)
        assert(e.update(t,7000,16,t<600)==E::Result::Continue);
    assert(!e.heard());
    for(uint32_t t=800;t<3500;t+=16)
        assert(e.update(t,950,16)==E::Result::Continue);
    assert(e.update(3500,950,16)==E::Result::NoSpeech);
    e.begin(0);
    // A short sound after the cue is insufficient evidence of a command.
    for(uint32_t t=500;t<612;t+=16)e.update(t,9000,16);
    e.update(620,900,16);assert(!e.heard());
    for(uint32_t t=1000;t<=1400;t+=16)e.update(t,2600,16);
    assert(e.heard() && e.speaking());
    // A natural 900 ms pause within a sentence must not submit it.
    for(uint32_t t=1416;t<2300;t+=16)assert(e.update(t,900,16)==E::Result::Continue);
    for(uint32_t t=2300;t<=2700;t+=16)assert(e.update(t,2200,16)==E::Result::Continue);
    for(uint32_t t=2716;t<3900;t+=16)assert(e.update(t,900,16)==E::Result::Continue);
    assert(e.update(3900,900,16)==E::Result::Complete);
    // Speech resuming exactly at the deadline gets time to confirm its onset.
    e.begin(0);
    for(uint32_t t=500;t<=900;t+=16)e.update(t,2600,16);
    for(uint32_t t=2100;t<=2300;t+=16)assert(e.update(t,2600,16)==E::Result::Continue);
    E late;room(late,100);late.begin(0);
    for(uint32_t t=5990;t<=6230;t+=16)assert(late.update(t,700,16)==E::Result::Continue);
    assert(late.heard());
    E quiet;room(quiet,40);uint32_t base=UINT32_MAX-300;quiet.begin(base);
    for(uint32_t dt=500;dt<=900;dt+=16)quiet.update(base+dt,350,16);
    assert(quiet.heard());assert(quiet.update(base+2100,45,16)==E::Result::Complete);
    puts("Endpoint: wake-only, delayed cue/echo, clicks, natural pauses, late/soft speech and clock wrap PASS");
}
