#pragma once
#include <math.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>

namespace WakeWord {
// A second, trainable linear head on microWakeWord's frozen [37,64]
// activations. It can only add a wake in agreement with the independent
// observer. A software reset never starts with this path armed.
class Student {
public:
    static constexpr unsigned Dim=4*64;
    static constexpr float Evidence=6;
    struct Head {
        int8_t weights[Dim]{};
        float bias=0;
    };
    struct Stats {
        uint32_t seen=0, retries=0, fitted=0, rejected=0, promoted=0, calls=0, rollback=0;
    };
    Stats stats{};
    bool active() const { return deployed; }
    bool validating() const { return testing; }
    bool dirty=false;
    const Head* checkpoint() const { return deployed?&live:testing?&candidate:nullptr; }
    bool restore(const Head& h) {
        if(testing || deployed || !isfinite(h.bias) || fabsf(h.bias)>127*16) return false;
        int peak=0;
        for(int w:h.weights) if(abs(w)>peak) peak=abs(w);
        if(peak!=127) return false;
        candidate=h;
        testing=true;
        return true;
    }

    // One proposal per sound. The background arm samples moderately similar
    // non-triggers sparsely, without starting a recording or querying a host.
    bool observe(float logit,const int8_t* embedding,uint32_t now) {
        tick(now);
        if(bound) return false;
        if(logit<Evidence) {
            if(low<16) ++low;
            if(!pending && !background && logit>=-24 && logit<=-4 &&
               (!sampled || now-sampledAt>=20000) && extract(embedding,example)) {
                background=true; sampled=true; sampledAt=now;
            }
            return false;
        }
        background=false;
        const bool crossing=low>=16;
        low=0;
        if(!crossing || pending || !extract(embedding,example)) return false;
        ++stats.seen;
        if(deployed && accepts(live,example)) {
            ++stats.calls;
            added=true;
            return true;
        }
        pending=true; at=now;
        return false;
    }
    void baseline(bool strong,uint32_t now) {
        tick(now);
        // A delayed onset in the same word isn't a miss.
        bound=strong && pending && now-at>=1200 && now-at<10000;
        pending=background=false;
        low=0;
    }
    void finish(bool confirmed,uint32_t now) {
        if(added) {
            if(!confirmed) rollback();
            else lastAnswer=now;
        } else if(bound && confirmed) {
            ++stats.retries;
            lastAnswer=now;
            learn(true);
        }
        pending=background=bound=added=false;
    }
    void cancel() {
        if(added) rollback();
        pending=background=bound=added=false;
        low=0;
    }
    void tick(uint32_t now) {
        if(deployed && now-lastAnswer>=86400000u) rollback();
        if(pending && now-at>=10000) {
            // A teacher-only event is ambiguous. Never teach it as negative,
            // but veto a candidate that would have rung for it.
            if(testing && accepts(candidate,example)) reject();
            pending=false;
        }
        if(background && now-sampledAt>=1500) {
            background=false;
            learn(false);
        }
    }
    void forget() {
        cancel();
        clearFit();
        memset(example,0,sizeof(example));
        live={}; candidate={}; stats={};
        sampled=deployed=testing=false;
        dirty=true;
    }
private:
    bool deployed=false,testing=false,added=false,pending=false,bound=false;
    bool sampled=false,background=false;
    unsigned low=16,positive=0,negative=0;
    uint32_t at=0,sampledAt=0,lastAnswer=0;
    Head live{},candidate{};
    float example[Dim]{},yes[Dim]{},no[Dim]{};

    // Pool the latest 36 time positions in four ordered groups. Unit norm
    // removes level changes. The embedding zero point is -128.
    static bool extract(const int8_t* input,float* x) {
        float length=0;
        for(unsigned k=0;k<Dim;k++) {
            int sum=0;
            for(unsigned j=0;j<9;j++) sum+=128+input[(1+9*(k/64)+j)*64+k%64];
            x[k]=float(sum);
            length+=x[k]*x[k];
        }
        if(length==0) return false;
        const float scale=1/sqrtf(length);
        for(unsigned k=0;k<Dim;k++) x[k]*=scale;
        return true;
    }
    static bool accepts(const Head& head,const float* x) {
        float dot=0;
        for(unsigned k=0;k<Dim;k++) dot+=head.weights[k]*x[k];
        return dot>head.bias;
    }
    void clearFit() {
        memset(yes,0,sizeof(yes)); memset(no,0,sizeof(no));
        positive=negative=0;
    }
    void reject() {
        ++stats.rejected;
        clearFit();
        candidate={}; testing=false; dirty=true;
    }
    void rollback() {
        ++stats.rollback;
        clearFit();
        live={}; candidate={}; deployed=testing=false; dirty=true;
    }
    void learn(bool retry) {
        if(testing) {
            if(accepts(candidate,example)!=retry) { reject(); return; }
            if(retry) ++positive;
            else ++negative;
            if(positive>=2 && negative>=12) {
                live=candidate; deployed=true; testing=false; dirty=true;
                ++stats.promoted;
                clearFit();
            }
            return;
        }
        if(retry ? positive>=3 : negative>=12) return;
        float* mean=retry?yes:no;
        const float rate=1.f/float(retry?++positive:++negative);
        for(unsigned k=0;k<Dim;k++) mean[k]+=rate*(example[k]-mean[k]);
        if(positive<3 || negative<12) return;

        // Class-centroid discriminant with a conservative positive margin, quantized once, then frozen for
        // entirely subsequent validation. No scores or examples in flash.
        float peak=0,dist=0;
        for(unsigned k=0;k<Dim;k++) {
            const float d=yes[k]-no[k];
            peak=fmaxf(peak,fabsf(d)); dist+=d*d;
        }
        if(dist<0.01f) { reject(); return; }
        candidate.bias=0;
        for(unsigned k=0;k<Dim;k++) {
            candidate.weights[k]=int8_t(lroundf(127*(yes[k]-no[k])/peak));
            candidate.bias+=candidate.weights[k]*(0.75f*yes[k]+0.25f*no[k]);
        }
        clearFit();
        ++stats.fitted;
        testing=true; dirty=true;
    }
};
}
