#include "frontend.h"
#include "frontend_util.h"
static struct FrontendState front;
int setup(void){
 struct FrontendConfig cfg;
 FrontendFillConfigWithDefaults(&cfg);
 cfg.window.size_ms=30;cfg.window.step_size_ms=10;cfg.filterbank.num_channels=40;
 cfg.filterbank.lower_band_limit=125;cfg.filterbank.upper_band_limit=7500;
 cfg.noise_reduction.min_signal_remaining=0.05;
 cfg.pcan_gain_control.enable_pcan=1;
 return FrontendPopulateState(&cfg,&front,16000);
}
int compute(int16_t* pcm,size_t n,uint16_t* values){
 FrontendReset(&front);
 size_t frames=0;
 while(n){
  size_t used=0;
  struct FrontendOutput out=FrontendProcessSamples(&front,pcm,n,&used);
  if(!used)break;
  pcm+=used;n-=used;
  if(out.size==40){for(int i=0;i<40;i++)values[frames*40+i]=out.values[i];frames++;}
 }
 return frames;
}
