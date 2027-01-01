#pragma once
#include <stdint.h>
#include "wake_student.h"

// Owned by the IPS10 audio task. No PCM, identifiers, wall clock or transcript
// in the replay window. One row per episode, never per inference or poll.
namespace WakeWord {
class Gate {
public:
    enum class Shape : uint8_t { None, Weak, Strong, Dip, Learned };
    enum class Outcome : uint8_t { Unknown, Quiet, Confirmed, Retry, Held };
    struct Row { Shape shape; Outcome outcome; };
    struct Policy { bool guard, rescue; };
    struct Stats {
        uint32_t confirmed=0, possibleFalse=0, possibleMiss=0, unknown=0;
        uint32_t withheld=0, rescued=0, rollbacks=0, faintRetries=0;
    };
    static constexpr unsigned Capacity=32;
    // Embedded int8 logistic step 0.5687845 gives ...62,93,128,163,194...
    // at the output. Only the immediate neighbour below 128 may be bridged.
    static constexpr unsigned DipScore=93, Flank=194, StrongMean=224;

    // Replay two independent alternatives. Guarding a soft call must have
    // helped in both periods and never cost a known or ambiguous activation.
    // A dip candidate that wasn't followed by a confirmed retry is a veto,
    // not a negative label. Freeze the candidate before the latest four.
    static Policy replay(const Row* rows, unsigned count) {
        if(count<12 || count>Capacity) return {false,false};
        unsigned quiet[2]{}, strong[2]{}, retries[2]{};
        bool guard=true, rescue=true;
        for(unsigned i=0;i<count;++i) {
            const Row r=rows[i];
            const unsigned group=i>=count-4;
            if(r.shape==Shape::Strong && r.outcome==Outcome::Confirmed) ++strong[group];
            if(r.shape==Shape::Weak) {
                if(r.outcome==Outcome::Quiet) ++quiet[group];
                else if(r.outcome!=Outcome::Held) guard=false;
            }
            if(r.shape==Shape::Dip) {
                if(r.outcome==Outcome::Retry) ++retries[group];
                else if(r.outcome!=Outcome::Confirmed) rescue=false;
            }
        }
        guard=guard && quiet[0]>=3 && quiet[1]>=1 && strong[0]>=3 && strong[1]>=1;
        rescue=rescue && retries[0]>=3 && retries[1]>=2;
        return {guard,rescue};
    }

    explicit Gate(bool allowRescue=false):allowRescue_(allowRescue) {}
    void attach(Student* student) { student_=student; }
    Student* student() const { return student_; }
    // The original gate always gets first refusal. A held word, a dip under
    // review or a turn waiting for a reply must not take this alternative.
    bool observe(float logit,const int8_t* embedding,uint32_t now) {
        if(!student_ || current_!=Shape::None || release_ || shadow_!=Shape::None ||
           quiet_!=Shape::None || !student_->observe(logit,embedding,now)) return false;
        current_=Shape::Learned;
        faint_=faintRetry_=false;
        resetFrames();
        return true;
    }
    const Stats& stats() const {return stats_;}
    Policy policy() const {return policy_;}
    unsigned retained() const {return count_;}
    void resetFrames() {frames_=release_=0;}
    bool pending() const {return submitted_;}
    // Only the discrete replay rows survive a restart. Policy and outstanding
    // correlations are cold until a fresh, matching Live response arrives.
    const Row* rows() const {return rows_;}
    bool restore(const Row* rows,unsigned n) {
        if(count_ || !rows || n>Capacity) return false;
        for(unsigned i=0;i<n;++i) {
            const auto r=rows[i];
            if(r.shape<Shape::Weak || r.shape>Shape::Dip || r.outcome>Outcome::Held ||
               (r.outcome==Outcome::Held && r.shape!=Shape::Weak) ||
               (r.outcome==Outcome::Quiet && r.shape==Shape::Dip) ||
               (r.outcome==Outcome::Retry && r.shape==Shape::Strong)) return false;
        }
        for(unsigned i=0;i<n;++i) rows_[i]=rows[i];
        count_=n;
        return true;
    }
    void forget() {
        interrupt();
        if(student_) student_->forget();
        count_=0; live_=false; stats_={}; policy_={false,false};
        for(auto& row:rows_) row={};
    }

    // Only scores after the model's existing warmup reach this method.
    // Baseline is exactly five consecutive >=128. A near miss requires five
    // *strong* scores and just one internal 20 ms dip, never a shorter word.
    bool score(uint8_t p,uint32_t now) {
        // Judge the first crossing once. A plateau from the same utterance
        // often saturates at 255 immediately after the weak onset.
        if(release_) {
            release_=p<128 ? release_-1 : 8;
            return false;
        }
        for(unsigned i=1;i<6;++i) scores_[i-1]=scores_[i];
        scores_[5]=p;
        if(frames_<6) ++frames_;
        // Observe much weaker attempts for diagnostics only. Never admit
        // one to the replay window or alter whether a chime can sound.
        if(frames_>=3 && current_==Shape::None && shadow_==Shape::None &&
           scores_[3]>=DipScore && scores_[4]>=DipScore && p>=DipScore &&
           scores_[3]<=128 && scores_[4]<=128 && p<=128 &&
           (scores_[3]==128 || scores_[4]==128 || p==128)) {
            faint_=true;
            faintAt_=now;
        }
        if(frames_<5 || p<128) return false;
        unsigned total=0, below=0;
        for(unsigned i=1;i<6;++i) {
            total+=scores_[i];
            if(scores_[i]<128) ++below;
        }
        Shape shape=Shape::None;
        if(!below) shape=total>=5*StrongMean?Shape::Strong:Shape::Weak;
        else if(frames_==6 && below==1 && scores_[0]>=Flank) {
            for(unsigned i=1;i<6;++i) {
                if(scores_[i]!=DipScore && scores_[i]<Flank) return false;
            }
            shape=Shape::Dip;
        }
        if(shape==Shape::None) return false;
        tick(now);
        // A new plausible utterance supersedes a still-unconfirmed one.
        if(current_!=Shape::None) complete(false);
        // Scores on one plateau are correlated. A stronger crossing in
        // the same word replaces a tentative miss, never labels a retry.
        bool separate=shadow_!=Shape::None && now-shadowAt_>=1200;
        faintRetry_=faint_ && now-faintAt_>=1200 && now-faintAt_<10000 && shape==Shape::Strong;
        faint_=false;
        if(quiet_!=Shape::None) resolveQuiet(false);
        // A second baseline crossing during the retry window gets the
        // original rule even for a quiet speaker. A confirmed retry vetoes
        // the guard. No dip can trigger without validated rescue evidence.
        const bool retry=separate && shadow_==Shape::Weak;
        if((shape==Shape::Weak && policy_.guard && !retry) ||
           (shape==Shape::Dip && !policy_.rescue)) {
            if(student_) student_->cancel();
            if(separate) resolveShadow(false);
            if(shadow_==Shape::None || (shape==Shape::Weak && shadow_==Shape::Dip)) {
                if(shape==Shape::Weak) ++stats_.withheld;
                shadow_=shape;
            }
            if(shape==Shape::Weak) {frames_=0; release_=8;}
            shadowAt_=now;
            return false;
        }
        if(!separate) shadow_=Shape::None;
        if(student_) student_->baseline(shape==Shape::Strong,now);
        current_=shape;
        if(shape==Shape::Dip) ++stats_.rescued;
        resetFrames();
        return true;
    }

    // The generation is bound by the mic owner before upload. Only a
    // correlated live-local answer can corroborate a previous missed call.
    void submitted(uint32_t id,uint32_t now) {
        if(current_!=Shape::None) {request_=id; submitted_=true; submittedAt_=now;}
    }
    void response(uint32_t id,bool answered,uint32_t now) {
        if(!submitted_ || !id || request_!=id) return;
        const bool confirmed=answered && now-submittedAt_<30000;
        if(confirmed && current_!=Shape::Learned) { live_=true; lastLive_=now; }
        complete(confirmed,now);
    }
    void noSpeech(uint32_t now) {
        if(current_==Shape::None) return;
        resolveShadow(false);
        faintRetry_=false;
        if(student_) student_->cancel();
        if(current_==Shape::Learned) { current_=Shape::None; submitted_=false; return; }
        quiet_=current_; quietAt_=now; current_=Shape::None; submitted_=false;
        if(quiet_==Shape::Dip) resolveQuiet(false);
    }
    void interrupt() {
        if(student_) student_->cancel();
        faint_=faintRetry_=false;
        resetFrames();
        resolveQuiet(false);
        if(current_!=Shape::None) complete(false);
        else resolveShadow(false);
    }
    void tick(uint32_t now) {
        if(student_) student_->tick(now);
        // Never carry a more sensitive operating point into extended
        // offline use or a different host that lacks Live confirmation.
        if(live_ && now-lastLive_>=86400000u) {live_=false; policy_={false,false};}
        if(faint_ && now-faintAt_>=10000) faint_=false;
        if(submitted_ && now-submittedAt_>=30000) complete(false);
        if(current_==Shape::None && shadow_!=Shape::None && now-shadowAt_>=10000) resolveShadow(false);
        if(quiet_!=Shape::None && now-quietAt_>=12000) resolveQuiet(true);
    }
private:
    Student* student_=nullptr;
    void complete(bool answered,uint32_t now=0) {
        if(student_) student_->finish(answered,now);
        // A learned activation can never validate itself, the guard or rescue.
        if(current_==Shape::Learned) { current_=Shape::None; submitted_=false; return; }
        if(answered && faintRetry_) ++stats_.faintRetries;
        faintRetry_=false;
        // The confirming turn and its predecessor are one observation.
        // Never allow one interaction to occupy both train and holdout.
        if(answered && shadow_!=Shape::None && (current_==Shape::Strong ||
           (shadow_==Shape::Weak && current_==Shape::Weak))) resolveShadow(true);
        else {
            resolveShadow(false);
            append(current_,answered?Outcome::Confirmed:Outcome::Unknown);
        }
        current_=Shape::None; submitted_=false;
    }
    void resolveShadow(bool retry) {
        if(shadow_!=Shape::None) append(shadow_,retry?Outcome::Retry:
            shadow_==Shape::Weak?Outcome::Held:Outcome::Unknown);
        shadow_=Shape::None;
    }
    void resolveQuiet(bool uninterrupted) {
        if(quiet_!=Shape::None) append(quiet_,uninterrupted?Outcome::Quiet:Outcome::Unknown);
        quiet_=Shape::None;
    }
    void append(Shape shape,Outcome outcome) {
        if(shape==Shape::None) return;
        if(outcome==Outcome::Confirmed) ++stats_.confirmed;
        else if(outcome==Outcome::Quiet) ++stats_.possibleFalse;
        else if(outcome==Outcome::Retry) ++stats_.possibleMiss;
        else ++stats_.unknown;
        if(count_==Capacity) {
            for(unsigned i=1;i<Capacity;++i) rows_[i-1]=rows_[i];
            --count_;
        }
        rows_[count_++]={shape,outcome};
        if(!live_) return;
        const Policy candidate=replay(rows_,count_);
        // Promotions require a clean holdout. Retain a validated change
        // between checks until contradicted or all supporting rows age out.
        bool weakSupport=false, dipSupport=false;
        for(unsigned i=0;i<count_;++i) {
            const auto r=rows_[i];
            if(r.shape==Shape::Weak && r.outcome==Outcome::Quiet) weakSupport=true;
            if(r.shape==Shape::Dip && r.outcome==Outcome::Retry) dipSupport=true;
        }
        const bool guard=candidate.guard || (policy_.guard && weakSupport &&
            !(shape==Shape::Weak && outcome!=Outcome::Quiet && outcome!=Outcome::Held));
        const bool rescue=allowRescue_ && (candidate.rescue || (policy_.rescue && dipSupport &&
            !(shape==Shape::Dip && outcome!=Outcome::Confirmed && outcome!=Outcome::Retry)));
        if((policy_.guard && !guard) || (policy_.rescue && !rescue)) ++stats_.rollbacks;
        policy_={guard,rescue};
    }
    const bool allowRescue_;
    Row rows_[Capacity]{};
    Stats stats_{};
    Policy policy_{false,false};
    unsigned count_=0,frames_=0;
    uint8_t scores_[6]{},release_=0;
    Shape current_=Shape::None,quiet_=Shape::None,shadow_=Shape::None;
    uint32_t request_=0,submittedAt_=0,quietAt_=0,shadowAt_=0;
    bool submitted_=false,live_=false;
    bool faint_=false,faintRetry_=false;
    uint32_t lastLive_=0,faintAt_=0;
};
}
