#pragma once
#include <array>
#include <atomic>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstddef>
#include <type_traits>

// The only method used on the realtime audio thread is push(). No socket,
// lock, allocation, or output-buffer write occurs here. Single producer/consumer.
namespace zi {
struct Packet {
    uint32_t magic = 0x3142495a; // ZIB1, little endian
    uint32_t rate = 48000, frames = 0, sequence = 0;
    std::array<float, 512> pcm{};
};
static_assert(sizeof(float) == 4 && sizeof(uint32_t) == 4);
static_assert(offsetof(Packet,pcm)==16);
class BridgeQueue {
    static constexpr uint32_t capacity=256, mask=capacity-1;
    std::array<Packet,capacity> slots{};
    std::atomic<uint32_t> writeIndex{0}, readIndex{0};
    uint32_t sequence=0;
public:
    std::atomic<bool> enabled{false};
    std::atomic<uint32_t> dropped{0};
    std::atomic<float> peakL{0}, peakR{0};
    static_assert(std::atomic<uint32_t>::is_always_lock_free);
    static_assert(std::atomic<float>::is_always_lock_free);
    template<class T> void push(const T* left, const T* right, int count, uint32_t rate) noexcept {
        float l=0,r=0;
        for(int i=0;i<count;++i) {
            l=std::max(l,float(std::abs(left[i])));
            r=std::max(r,float(std::abs(right[i])));
        }
        peakL.store(l,std::memory_order_relaxed); peakR.store(r,std::memory_order_relaxed);
        if(!enabled.load(std::memory_order_acquire)) return;
        for(int j=0;j<count;) {
            const int n=std::min(count-j,256);
            const auto w=writeIndex.load(std::memory_order_relaxed);
            const auto rd=readIndex.load(std::memory_order_acquire);
            if(w-rd>=capacity) dropped.fetch_add(uint32_t(n),std::memory_order_relaxed);
            else {
                auto& p=slots[w&mask]; p.rate=rate;p.frames=uint32_t(n);p.sequence=sequence;
                for(int i=0;i<n;++i){p.pcm[2*i]=float(left[j+i]);p.pcm[2*i+1]=float(right[j+i]);}
                writeIndex.store(w+1,std::memory_order_release);
            }
            sequence+=uint32_t(n);j+=n;
        }
    }
    bool pop(Packet& p) noexcept {
        auto r=readIndex.load(std::memory_order_relaxed);
        if(r==writeIndex.load(std::memory_order_acquire))return false;
        p=slots[r&mask];readIndex.store(r+1,std::memory_order_release);return true;
    }
    void discard() noexcept {Packet p; while(pop(p)){}}
};
}
