#include "LocalServer.h"
#include <juce_audio_utils/juce_audio_utils.h>
#include "BinaryData.h"

class BridgeProcessor final : public juce::AudioProcessor {
public:
    zi::BridgeQueue queue;
    zi::LocalServer server{queue,[](const std::string& n)->std::optional<zi::Asset>{
        const char* data=nullptr; int size=0; const char* mime=nullptr;
        if(n=="index.html"){data=BinaryData::index_html;size=BinaryData::index_htmlSize;mime="text/html; charset=utf-8";}
        else if(n=="studio.js"){data=BinaryData::studio_js;size=BinaryData::studio_jsSize;mime="text/javascript; charset=utf-8";}
        else if(n=="studio.css"){data=BinaryData::studio_css;size=BinaryData::studio_cssSize;mime="text/css; charset=utf-8";}
        else if(n=="remix.js"){data=BinaryData::remix_js;size=BinaryData::remix_jsSize;mime="text/javascript; charset=utf-8";}
        else if(n=="stem-worklet.js"){data=BinaryData::stem_worklet_js;size=BinaryData::stem_worklet_jsSize;mime="text/javascript; charset=utf-8";}
        else if(n=="bridge.js"){data=BinaryData::bridge_js;size=BinaryData::bridge_jsSize;mime="text/javascript; charset=utf-8";}
        else if(n=="bridge-worklet.js"){data=BinaryData::bridge_worklet_js;size=BinaryData::bridge_worklet_jsSize;mime="text/javascript; charset=utf-8";}
        if(!data)return std::nullopt;return zi::Asset{std::string(data,size),mime};
    }};
    std::atomic<uint32_t> rate{48000};
    BridgeProcessor():AudioProcessor(BusesProperties().withInput("Stereo In",juce::AudioChannelSet::stereo(),true).withOutput("Stereo Out",juce::AudioChannelSet::stereo(),true)){setLatencySamples(0);}
    const juce::String getName() const override{return "ZI VocalRoom Bridge";}
    void prepareToPlay(double s,int) override{rate.store(uint32_t(s));}
    void releaseResources() override{}
    bool isBusesLayoutSupported(const BusesLayout& l)const override{return l.getMainInputChannelSet()==juce::AudioChannelSet::stereo()&&l.getMainOutputChannelSet()==juce::AudioChannelSet::stereo();}
    bool supportsDoublePrecisionProcessing()const override{return true;}
    template<class T> void pass(juce::AudioBuffer<T>& b) noexcept {
        if(b.getNumChannels()>=2&&b.getNumSamples()>0&&!isNonRealtime())
            queue.push(b.getReadPointer(0),b.getReadPointer(1),b.getNumSamples(),rate.load(std::memory_order_relaxed));
    }
    void processBlock(juce::AudioBuffer<float>& b,juce::MidiBuffer&)override{pass(b);}
    void processBlock(juce::AudioBuffer<double>& b,juce::MidiBuffer&)override{pass(b);}
    bool acceptsMidi()const override{return false;}bool producesMidi()const override{return false;}bool isMidiEffect()const override{return false;}
    double getTailLengthSeconds()const override{return 0;}
    int getNumPrograms()override{return 1;}int getCurrentProgram()override{return 0;}void setCurrentProgram(int)override{}
    const juce::String getProgramName(int)override{return {};}void changeProgramName(int,const juce::String&)override{}
    void getStateInformation(juce::MemoryBlock& b)override{b.reset();}void setStateInformation(const void*,int)override{}
    bool hasEditor()const override{return true;}
    juce::AudioProcessorEditor* createEditor()override;
};
class BridgeEditor final : public juce::AudioProcessorEditor, private juce::Timer {
    BridgeProcessor& p;juce::TextButton open{"Open VocalRoom"},stop{"Disconnect"};juce::Label state,info;
    const juce::Colour mint{0xff88ead4};
    void timerCallback()override{
        const bool active=p.server.isRunning(), live=p.queue.enabled.load();
        state.setText(live?"BROWSER CONNECTED":active?"READY · WAITING FOR BROWSER":"DISCONNECTED",juce::dontSendNotification);
        state.setColour(juce::Label::textColourId,live?mint:juce::Colour(0xffc4ccd4));
        info.setText(juce::String(int(p.rate.load()))+" Hz · 2 channels · dropped frames "+juce::String(p.queue.dropped.load()),juce::dontSendNotification);
        stop.setEnabled(active);repaint();
    }
    void meter(juce::Graphics& g,juce::Rectangle<float> r,float peak,const juce::String& name){
        g.setColour(juce::Colour(0xff9aaab6));g.drawText(name,r.removeFromLeft(20).toNearestInt(),juce::Justification::centredLeft);
        g.setColour(juce::Colour(0xff293a45));g.fillRoundedRectangle(r,4);
        auto fraction=juce::jlimit(0.f,1.f,(juce::Decibels::gainToDecibels(peak,-60.f)+60.f)/60.f);
        g.setColour(peak>=1.f?juce::Colour(0xffff806f):mint);g.fillRoundedRectangle(r.withWidth(r.getWidth()*fraction),4);
    }
public:
    explicit BridgeEditor(BridgeProcessor& owner):AudioProcessorEditor(owner),p(owner){
        setSize(440,280);setResizable(true,true);setResizeLimits(400,265,850,440);
        for(auto* c:{static_cast<juce::Component*>(&open),static_cast<juce::Component*>(&stop),static_cast<juce::Component*>(&state),static_cast<juce::Component*>(&info)})addAndMakeVisible(c);
        open.setColour(juce::TextButton::buttonColourId,juce::Colour(0xff217970));stop.setColour(juce::TextButton::buttonColourId,juce::Colour(0xff344552));
        state.setFont(juce::Font(14.f,juce::Font::bold));info.setFont(juce::Font(13.f));info.setColour(juce::Label::textColourId,juce::Colour(0xffaebdc6));
        open.onClick=[this]{if(!p.server.start()){state.setText("LOCAL BRIDGE FAILED TO START",juce::dontSendNotification);return;}juce::URL(juce::String(p.server.url())).launchInDefaultBrowser();};
        stop.onClick=[this]{p.server.stop();};startTimerHz(20);timerCallback();
    }
    void paint(juce::Graphics& g)override{
        g.fillAll(juce::Colour(0xff14212b));g.setColour(mint);g.setFont(juce::Font(23.f,juce::Font::bold));g.drawText("ZI  VocalRoom Bridge",20,15,getWidth()-40,34,juce::Justification::centredLeft);
        g.setColour(juce::Colour(0xffaebdc6));g.setFont(14.f);g.drawText("Stereo passthrough  /  0 samples added latency",20,50,getWidth()-40,25,juce::Justification::centredLeft);
        meter(g,{20.f,110.f,float(getWidth()-40),14.f},p.queue.peakL.load(),"L");meter(g,{20.f,134.f,float(getWidth()-40),14.f},p.queue.peakR.load(),"R");
        g.setColour(juce::Colour(0xffaebdc6));g.setFont(12.f);g.drawText("Place last on your vocal bus, after vocal FX and returns.",20,getHeight()-26,getWidth()-40,20,juce::Justification::centredLeft);
    }
    void resized()override{state.setBounds(20,77,getWidth()-40,25);info.setBounds(20,155,getWidth()-40,24);open.setBounds(20,190,getWidth()-155,40);stop.setBounds(getWidth()-125,190,105,40);}
};
juce::AudioProcessorEditor* BridgeProcessor::createEditor(){return new BridgeEditor(*this);}
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter(){return new BridgeProcessor();}
