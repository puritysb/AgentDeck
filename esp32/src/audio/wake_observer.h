#pragma once
#include <stdint.h>
#include <string.h>
#include "wake_observer_weights.h"

namespace WakeWord {
// Separate causal speech classifier. Its only input is the current pair of
// frontend frames. It cannot see the microWakeWord output or its hidden state.
class Observer {
    template<unsigned Channels, unsigned Dilation>
    struct Layer {
        static constexpr unsigned History=4*Dilation+1;
        float ring[History][Channels]{};
        unsigned next=0;
        void apply(const float* x, const float (&weights)[12*Channels*5],
                   const float (&bias)[12], float* result) {
            memcpy(ring[next],x,sizeof(ring[0]));
            next=(next+1)%History;
            for(unsigned j=0;j<12;j++) {
                float v=bias[j];
                // Export order is (output, time, input).
                const float* w=weights+j*Channels*5;
                for(unsigned t=0;t<5;t++) {
                    const float* row=ring[(next+t*Dilation)%History];
                    for(unsigned c=0;c<Channels;c++) v+=row[c]*(*w++);
                }
                result[j]=v>0?v:0;
            }
        }
    };
    Layer<20,1> a;
    Layer<12,2> b;
    Layer<12,4> c,d;
    float previous[2]{};
    unsigned frames=0;
public:
    void reset() { frames=0; }
    // First 44 outputs after a stream break depend on padded or old frames.
    // Wait for three complete windows before emitting a smoothed score.
    float push(const int8_t* input) {
        using namespace ObserverWeights;
        float x[20],y[12],z[12];
        for(unsigned i=0;i<20;i++) {
            const int8_t* p=input+2*i;
            x[i]=float(p[0]+p[1]+p[40]+p[41])/512;
        }
        a.apply(x,w0,b0,y); b.apply(y,w1,b1,z);
        c.apply(z,w2,b2,y); d.apply(y,w3,b3,z);
        float logit=b4[0];
        for(unsigned j=0;j<12;j++) logit+=z[j]*w4[j];
        const float mean=(logit+previous[0]+previous[1])/3;
        previous[0]=previous[1]; previous[1]=logit;
        if(frames<46) { ++frames; return -1000; }
        return mean;
    }
};
}
