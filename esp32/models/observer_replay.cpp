// Host-only replay. Audio and device I/O stay outside this harness.
#include "../src/audio/wake_observer.h"
#include "../src/audio/wake_gate.h"

namespace {
using namespace WakeWord;
Student student;
uint32_t now=0;
}

// Supply synthetic background or a simulated successful retry. The caller
// chooses separate development clips. No validation or deployment short-cut.
extern "C" void example(const int8_t* embedding,int retry) {
    now+=22000;
    for(int i=0;i<20;i++) student.observe(-80,embedding,now+=20);
    if(student.observe(retry?8:-8,embedding,now+=20)) student.finish(true,now+=2500);
    else if(retry) {
        student.baseline(true,now+=2300);
        student.finish(true,now+=1800);
    } else student.tick(now+=2000);
}

extern "C" int promoted() { return student.active(); }

// Run each held-out trial on a copy of the same model. Neither labels nor
// model updates can leak into the next trial. Keep the score stream going
// after a hit so baseline and challenger both get the entire clip.
extern "C" int replay(const int8_t* input,const uint8_t* scores,const int8_t* features,
                      int count,int* first) {
    Observer observer{};
    Student frozen=student;
    Gate gate(true),original(true);
    gate.attach(&frozen);
    int flags=0;
    first[0]=first[1]=-1;
    for(int i=0;i<count;i++) {
        const float logit=observer.push(input+80*i);
        if(i<50) continue;
        const uint32_t t=now+i*20;
        if(logit>=Student::Evidence && first[0]<0) first[0]=i;
        if(logit>=-24 && logit<=-4 && first[1]<0) first[1]=i;
        if(!(flags&1) && original.score(scores[i],t)) flags|=1;
        gate.tick(t);
        if(!(flags&2) && (gate.score(scores[i],t) ||
            gate.observe(logit,features+2368*i,t))) flags|=2;
    }
    return flags;
}
